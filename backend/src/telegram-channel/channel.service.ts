import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  ne,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import {
  channelClaimSchema,
  channelFailedSchema,
  channelSentSchema,
  type ChannelPostItem,
  type GameChannelPostDto,
  type GameTextField,
} from '@nri/shared';
import type { AppDeps } from '../app.js';
import type { Tx } from '../applications/applications.rules.js';
import { channelPosts, games, sanctions, textAlerts, users } from '../db/schema/index.js';
import { isTransientDbError } from '../db/errors.js';
import { openGamePredicate } from '../games/games.search.js';
import { loadGames, toGameDto } from '../games/games.service.js';
import { toGameView } from '../games/games.visibility.js';
import { AppError } from '../http/errors.js';
import { logger } from '../lib/logger.js';
import { activeAt, isPaid } from '../moderation/sanctions.enforce.js';
import { outboxBackoffMs } from '../notifications/telegram-outbox.js';
import { checkField, gameTexts } from '../text-guard/texts.js';
import { CHANNEL_REMOVED_TEXT, channelPost, type ChannelPost } from './channel-post.js';
import { channelPostUrl } from './channel-url.js';

export const CHANNEL_RECONCILE_JOB = 'telegram.channel_reconcile';
export const CHANNEL_RECONCILE_EVERY_MS = 2 * 60_000;
/** Не більше стількох ігор кожної вибірки за прогін (решта — наступним). */
export const CHANNEL_RECONCILE_LIMIT = 200;
/** Довше за найповільнішу пачку бота (3 дописи з таймаутом Telegram і паузами). */
export const CHANNEL_LOCK_MS = 4 * 60_000;
export const CHANNEL_MAX_ATTEMPTS = 5;
/** Зміна лише кількості місць — не частіше одного редагування за стільки. */
export const CHANNEL_SEATS_EVERY_MS = 10 * 60_000;
/** Новий допис тієї самої гри — не раніше ніж через стільки після попереднього. */
export const CHANNEL_REPOST_MS = 60 * 60_000;
/** Канал недосяжний (немає прав тощо): наступна спроба. */
export const CHANNEL_UNREACHABLE_MS = 15 * 60_000;
/** Після вичерпаних спроб — знову через добу. */
export const CHANNEL_REVIVE_MS = 24 * 60 * 60_000;
/** `last_error` публікації без відповіді: допис міг з'явитися, тож сама не повторюється. */
export const OUTCOME_UNKNOWN = 'outcome unknown';

const LAST_ERROR_MAX = 255;

type Deps = Pick<AppDeps, 'db' | 'env'>;
type PostRow = typeof channelPosts.$inferSelect;
type PostPatch = Partial<typeof channelPosts.$inferInsert>;

const later = (a: Date, b: Date): Date => (a > b ? a : b);
const plus = (d: Date, ms: number): Date => new Date(d.getTime() + ms);

// ---------- бажаний стан ----------

interface Desired {
  post: ChannelPost | null;
  consent: boolean;
}

/** Що має бути в каналі для кожної гри зараз (ігор, яких немає, у відповіді немає). */
async function desiredPosts(deps: Deps, ids: number[], now: Date): Promise<Map<number, Desired>> {
  const out = new Map<number, Desired>();
  if (ids.length === 0) return out;
  const { db, env } = deps;
  const loaded = await loadGames(deps, inArray(games.id, ids));
  if (loaded.length === 0) return out;
  const gmIds = [...new Set(loaded.map((l) => l.row.gmUserId))];
  const inactive = await db
    .select({ id: users.id })
    .from(users)
    .where(and(inArray(users.id, gmIds), or(ne(users.status, 'active'), eq(users.isBanned, true))));
  const noPaid = await db
    .select({ id: sanctions.userId })
    .from(sanctions)
    .where(
      and(inArray(sanctions.userId, gmIds), eq(sanctions.type, 'no_paid_create'), activeAt(now)),
    );
  const alerts = await db
    .select({ gameId: textAlerts.entityId, field: textAlerts.field })
    .from(textAlerts)
    .where(
      and(
        eq(textAlerts.source, 'game'),
        inArray(textAlerts.entityId, ids),
        isNull(textAlerts.supersededAt),
        ne(textAlerts.adminState, 'false_alarm'),
      ),
    );
  const gone = new Set(inactive.map((u) => u.id));
  const noPaidGms = new Set(noPaid.map((s) => s.id));
  for (const l of loaded) {
    const { row } = l;
    // Теми каталогу в допис не входять.
    const dto = toGameDto(
      l,
      { contentWarningIds: [], lineWarningIds: [], veilWarningIds: [] },
      now,
    );
    const texts = gameTexts(row);
    const post = channelPost(
      {
        view: toGameView(dto, row.gmUserId, null, false, now),
        consent: row.showInChannel,
        gmBlocked: gone.has(row.gmUserId) || (isPaid(row.priceUah) && noPaidGms.has(row.gmUserId)),
        dead: row.deadAt !== null,
        textBlocked: alerts.some(
          (a) =>
            a.gameId === row.id &&
            checkField(a.field, texts[a.field as GameTextField] ?? []).verdict === 'block',
        ),
      },
      env.PUBLIC_BASE_URL,
      now,
    );
    out.set(row.id, { post, consent: row.showInChannel });
  }
  return out;
}

/** Чи є що робити боту. */
function needsWork(row: PostRow, post: ChannelPost | null): boolean {
  if (row.messageId === null) return post?.open ?? false;
  return post === null || post.hash !== row.contentHash;
}

/** Зміна рядка під бажаний стан; `null` — усе вже так. Виданий боту рядок не чіпаємо. */
function transition(row: PostRow, d: Desired, now: Date): PostPatch | null {
  if (row.lockedUntil !== null) return null;
  const { post } = d;
  const need = needsWork(row, post);
  const fresh = { attempts: 0, lastError: null };
  if (row.state === 'failed') {
    if (row.messageId === null && !d.consent) return { state: 'removed', ...fresh };
    if (row.messageId === null && row.lastError === OUTCOME_UNKNOWN) return null;
    // Прибрати зайве — одразу, навіть якщо не вдавалося правити.
    const removal = row.messageId !== null && post === null && row.lastAction !== 'delete';
    if (need && !removal && row.nextTryAt > now) return null;
  }
  const idle = row.messageId === null ? 'removed' : 'posted';
  if (!need) {
    if (row.state === idle && !row.dirty) return null;
    return { state: idle, dirty: false, ...fresh };
  }
  const state = row.messageId === null ? 'pending' : post ? 'posted' : 'removing';
  let due = now;
  if (row.messageId === null) {
    if (row.postedAt) due = later(now, plus(row.postedAt, CHANNEL_REPOST_MS));
  } else if (post && post.baseHash === row.baseHash && row.editedAt) {
    due = later(now, plus(row.editedAt, CHANNEL_SEATS_EVERY_MS));
  }
  if (!row.dirty) return { state, dirty: true, nextTryAt: due, ...fresh };
  // Після помилки час повтору вже призначено.
  const keep = row.lastError !== null || row.nextTryAt <= due;
  if (keep && row.state === state) return null;
  return keep ? { state } : { state, nextTryAt: due };
}

/** Звіряє рядки зазначених ігор із бажаним станом. */
async function reconcileGames(deps: Deps, ids: number[], now: Date): Promise<void> {
  if (ids.length === 0) return;
  const { db } = deps;
  const desired = await desiredPosts(deps, ids, now);
  const known = await db.select().from(channelPosts).where(inArray(channelPosts.gameId, ids));
  const rowOf = new Map(known.map((r) => [r.gameId, r]));
  let failure: unknown;
  for (const [gameId, d] of desired) {
    try {
      const row = rowOf.get(gameId);
      if (row ? !transition(row, d, now) : !d.consent) continue;
      await db.transaction(async (tx) => {
        if (!row) {
          await tx
            .insert(channelPosts)
            .values({ gameId, nextTryAt: now })
            .onDuplicateKeyUpdate({ set: { gameId: sql`${channelPosts.gameId}` } });
        }
        const locked = await lockRow(tx, gameId);
        const patch = locked && transition(locked, d, now);
        if (patch) {
          await tx.update(channelPosts).set(patch).where(eq(channelPosts.gameId, gameId));
        }
      });
    } catch (err) {
      logger.error({ err }, `telegram channel: reconcile game ${gameId} failed`);
      if (isTransientDbError(err)) failure ??= err;
    }
  }
  await db.update(channelPosts).set({ checkedAt: now }).where(inArray(channelPosts.gameId, ids));
  if (failure) throw failure;
}

async function lockRow(tx: Tx, gameId: number): Promise<PostRow | undefined> {
  const [row] = await tx
    .select()
    .from(channelPosts)
    .where(eq(channelPosts.gameId, gameId))
    .for('update');
  return row;
}

/** Статуси, у яких гра може з'явитися в каналі вперше чи знову. */
const RECRUITS: SQL = inArray(games.status, ['recruiting', 'started']);

/**
 * Періодичне звірення каналу з іграми (раз на 2 хв): змін багато (склад, бани, тривоги, вік,
 * детектор «мертвих»), і жоден їхній запис про канал знати не мусить. Три обмежені вибірки: дописи,
 * які вже не можна показувати (поза чергою); нові ігри зі згодою; решта — по колу, найдавніше
 * звірені першими (завершені ігри теж: майстра можуть заблокувати пізніше).
 */
export async function reconcileChannelPosts(
  deps: Deps,
  now: Date = new Date(),
  limit = CHANNEL_RECONCILE_LIMIT,
): Promise<void> {
  if (!deps.env.TELEGRAM_GAMES_CHANNEL_ID) return;
  const { db } = deps;
  const posts = () =>
    db
      .select({ id: channelPosts.gameId })
      .from(channelPosts)
      .innerJoin(games, eq(games.id, channelPosts.gameId))
      .innerJoin(users, eq(users.id, games.gmUserId));
  const unwanted = await posts()
    .where(
      and(
        inArray(channelPosts.state, ['pending', 'posted']),
        or(
          eq(games.showInChannel, false),
          ne(games.ageRating, 'none'),
          eq(games.closedByAdmin, true),
          isNotNull(games.deadAt),
          ne(users.status, 'active'),
          eq(users.isBanned, true),
        ),
      ),
    )
    .limit(limit);
  const added = await db
    .select({ id: games.id })
    .from(games)
    .leftJoin(channelPosts, eq(channelPosts.gameId, games.id))
    .where(
      and(
        eq(games.showInChannel, true),
        RECRUITS,
        isNotNull(games.publishedAt),
        openGamePredicate(now),
        isNull(channelPosts.gameId),
      ),
    )
    .orderBy(desc(games.id))
    .limit(limit);
  const round = await posts()
    .where(or(ne(channelPosts.state, 'removed'), and(eq(games.showInChannel, true), RECRUITS)))
    .orderBy(asc(channelPosts.checkedAt), asc(channelPosts.gameId))
    .limit(limit);
  const ids = [...new Set([...unwanted, ...added, ...round].map((r) => r.id))];
  await reconcileGames(deps, ids, now);
}

/** Звірення однієї гри одразу після зміни; збій лише в журнал (надолужить періодичне). */
export async function syncChannelPost(
  deps: Deps,
  gameId: number,
  now: Date = new Date(),
): Promise<void> {
  if (!deps.env.TELEGRAM_GAMES_CHANNEL_ID) return;
  try {
    await reconcileGames(deps, [gameId], now);
  } catch (err) {
    logger.error({ err }, `telegram channel: sync game ${gameId} failed`);
  }
}

/** Стан допису для майстра; `null` — допису немає й не буде. */
export async function channelPostDto(
  deps: Deps,
  gameId: number,
): Promise<GameChannelPostDto | null> {
  const [row] = await deps.db.select().from(channelPosts).where(eq(channelPosts.gameId, gameId));
  if (!row || row.state === 'removed') return null;
  return {
    state: row.state,
    url:
      row.messageId !== null && row.chatId !== null
        ? channelPostUrl(deps.env, row.chatId, row.messageId)
        : null,
  };
}

// ---------- бот ----------

const UNLOCKED = { lockedUntil: null } as const;
/** Чи дійшов останній виданий текст, невідомо: звіряти нема з чим. */
const UNKNOWN_TEXT = { contentHash: null, baseHash: null } as const;

/** Лок сплив без звіту: публікація — невідомо, чи вийшла (без повтору); решта — ще раз. */
async function releaseExpired(tx: Tx, now: Date): Promise<void> {
  const expired = lt(channelPosts.lockedUntil, now);
  await tx
    .update(channelPosts)
    .set({
      state: 'failed',
      dirty: false,
      lastError: OUTCOME_UNKNOWN,
      ...UNLOCKED,
      ...UNKNOWN_TEXT,
    })
    .where(and(expired, isNull(channelPosts.messageId), eq(channelPosts.lastAction, 'send')));
  await tx
    .update(channelPosts)
    .set({
      state: 'failed',
      dirty: false,
      lastError: 'lock expired',
      nextTryAt: plus(now, CHANNEL_REVIVE_MS),
      ...UNLOCKED,
      ...UNKNOWN_TEXT,
    })
    .where(and(expired, sql`${channelPosts.attempts} >= ${CHANNEL_MAX_ATTEMPTS}`));
  await tx
    .update(channelPosts)
    .set({ ...UNLOCKED, ...UNKNOWN_TEXT })
    .where(expired);
}

/**
 * Видає боту завдання: `FOR UPDATE SKIP LOCKED` і лок не дають видати рядок двічі. Дія й текст
 * рахуються вже після блокування з поточної гри, тож щойно відкликана згода, піднятий вік чи
 * закриття не публікуються, навіть якщо звірення ще не було. Канал вимкнено — нічого.
 */
export async function claimChannelPosts(
  deps: Deps,
  body: unknown,
  now: Date = new Date(),
): Promise<ChannelPostItem[]> {
  const { limit } = channelClaimSchema.parse(body ?? {});
  const { db, env } = deps;
  const channelId = env.TELEGRAM_GAMES_CHANNEL_ID;
  if (!channelId) return [];
  const rows = await db.transaction(
    async (tx) => {
      await releaseExpired(tx, now);
      const picked = await tx
        .select()
        .from(channelPosts)
        .where(
          and(
            eq(channelPosts.dirty, true),
            lte(channelPosts.nextTryAt, now),
            isNull(channelPosts.lockedUntil),
          ),
        )
        .orderBy(asc(channelPosts.nextTryAt))
        .limit(limit)
        .for('update', { skipLocked: true });
      if (picked.length === 0) return [];
      await tx
        .update(channelPosts)
        .set({
          lockedUntil: plus(now, CHANNEL_LOCK_MS),
          attempts: sql`${channelPosts.attempts} + 1`,
          // До рішення нижче дії ще немає: збій тут — не «невідомий наслідок».
          lastAction: null,
        })
        .where(
          inArray(
            channelPosts.gameId,
            picked.map((r) => r.gameId),
          ),
        );
      return picked;
    },
    { isolationLevel: 'read committed' },
  );
  const desired = await desiredPosts(
    deps,
    rows.map((r) => r.gameId),
    now,
  );
  const items: ChannelPostItem[] = [];
  for (const row of rows) {
    const { gameId, messageId } = row;
    const post = desired.get(gameId)?.post ?? null;
    const set = (patch: PostPatch) =>
      db.update(channelPosts).set(patch).where(eq(channelPosts.gameId, gameId));
    if (!needsWork(row, post)) {
      await set({
        state: messageId === null ? 'removed' : 'posted',
        dirty: false,
        attempts: 0,
        lastError: null,
        lastAction: row.lastAction,
        ...UNLOCKED,
      });
    } else if (messageId !== null && (post === null || row.chatId === null)) {
      await set({ state: 'removing', lastAction: 'delete', ...UNKNOWN_TEXT });
      items.push({
        gameId,
        chatId: row.chatId ?? channelId,
        action: 'delete',
        messageId,
        text: CHANNEL_REMOVED_TEXT,
      });
    } else if (post !== null) {
      const action = messageId === null ? 'send' : 'edit';
      const chatId = messageId === null ? channelId : row.chatId!;
      await set({
        state: messageId === null ? 'pending' : 'posted',
        chatId,
        lastAction: action,
        contentHash: post.hash,
        baseHash: post.baseHash,
      });
      items.push({ gameId, chatId, action, messageId, text: post.text });
    }
  }
  return items;
}

/**
 * Звіт бота про успіх (ідемпотентно; запізнілий — теж: допис уже є, і втратити його не можна).
 * Одразу звіряється: поки бот працював, гра могла змінитися.
 */
export async function markChannelSent(
  deps: Deps,
  gameId: number,
  body: unknown,
  now: Date = new Date(),
): Promise<void> {
  const { action, messageId } = channelSentSchema.parse(body);
  await deps.db.transaction(async (tx) => {
    const row = await lockRow(tx, gameId);
    if (!row) throw new AppError(404, 'NOT_FOUND');
    const done = { dirty: false, attempts: 0, lastError: null, ...UNLOCKED };
    let patch: PostPatch | null = null;
    if (action === 'send') {
      if (row.messageId === messageId) return;
      if (row.messageId !== null) {
        logger.warn(`telegram channel: second post of game ${gameId}`);
      }
      patch = { state: 'posted', messageId, postedAt: now, editedAt: now, ...done };
    } else if (row.messageId !== messageId) {
      return; // про допис, якого ми вже не ведемо
    } else if (action === 'edit') {
      // Чужий (запізнілий) звіт не знімає локу іншої дії.
      if (row.lockedUntil === null || row.lastAction !== 'edit') return;
      patch = { state: 'posted', editedAt: now, ...done };
    } else {
      patch = { state: 'removed', messageId: null, chatId: null, ...done, ...UNKNOWN_TEXT };
    }
    await tx.update(channelPosts).set(patch).where(eq(channelPosts.gameId, gameId));
  });
  await syncChannelPost(deps, gameId, now);
}

/**
 * Звіт бота про невдачу (спробу зараховано при видачі). Тимчасова — повтор із затримкою, до 5
 * спроб; далі чи остаточна — `failed`, і звірення спробує за добу. `uncertain` публікація сама не
 * повторюється (майстер може вимкнути й увімкнути показ). Канал недосяжний — чекають і всі інші.
 */
export async function markChannelFailed(
  deps: Deps,
  gameId: number,
  body: unknown,
  now: Date = new Date(),
): Promise<void> {
  const input = channelFailedSchema.parse(body);
  const lastError = (input.error ?? 'failed').slice(0, LAST_ERROR_MAX);
  const retryAt = (ms: number) => plus(now, Math.max(ms, (input.retryAfterSec ?? 0) * 1000));
  await deps.db.transaction(async (tx) => {
    const row = await lockRow(tx, gameId);
    if (!row) throw new AppError(404, 'NOT_FOUND');
    // Запізнілий звіт: рядок уже не виданий або виданий з іншою дією.
    if (row.lockedUntil === null || row.lastAction !== input.action) return;
    const base = { ...UNLOCKED, ...UNKNOWN_TEXT };
    let patch: PostPatch;
    if (input.messageGone) {
      patch = {
        ...base,
        state: 'removed',
        messageId: null,
        chatId: null,
        dirty: false,
        attempts: 0,
        lastError: null,
      };
    } else if (input.rateLimited) {
      patch = {
        ...base,
        attempts: Math.max(0, row.attempts - 1),
        nextTryAt: retryAt(1000),
        lastError,
      };
    } else if (input.uncertain && input.action === 'send') {
      patch = { ...base, state: 'failed', dirty: false, lastError: OUTCOME_UNKNOWN };
    } else if (input.retryable && row.attempts < CHANNEL_MAX_ATTEMPTS) {
      const delay = input.channelUnreachable
        ? CHANNEL_UNREACHABLE_MS
        : outboxBackoffMs(Math.max(1, row.attempts));
      patch = { ...base, nextTryAt: retryAt(delay), lastError };
    } else {
      patch = {
        ...base,
        state: 'failed',
        dirty: false,
        nextTryAt: plus(now, CHANNEL_REVIVE_MS),
        lastError,
      };
    }
    await tx.update(channelPosts).set(patch).where(eq(channelPosts.gameId, gameId));
  });
  if (input.channelUnreachable) {
    const until = plus(now, CHANNEL_UNREACHABLE_MS);
    await deps.db
      .update(channelPosts)
      .set({ nextTryAt: until, lastError: 'channel unreachable' })
      .where(
        and(
          eq(channelPosts.dirty, true),
          isNull(channelPosts.lockedUntil),
          lt(channelPosts.nextTryAt, until),
        ),
      );
  }
  if (input.messageGone) await syncChannelPost(deps, gameId, now);
}
