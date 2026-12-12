import {
  and,
  asc,
  desc,
  eq,
  gt,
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
  dayNumber,
  DEFAULT_TIMEZONE,
  fromDayNumber,
  localDate,
  toZoned,
  zonedToUtc,
  type ChannelPostItem,
  type GameChannelPostDto,
  type GameChannelPostReason,
  type GameTextField,
  type PublicGameDto,
} from '@nri/shared';
import type { AppDeps } from '../app.js';
import type { Tx } from '../applications/applications.rules.js';
import type { Db } from '../db/client.js';
import { channelPosts, games, sanctions, textAlerts, users } from '../db/schema/index.js';
import { isTransientDbError, retryDeadlock } from '../db/errors.js';
import { openGamePredicate } from '../games/games.search.js';
import { loadGames, toGameDto } from '../games/games.service.js';
import { toGameView } from '../games/games.visibility.js';
import { AppError } from '../http/errors.js';
import { logger } from '../lib/logger.js';
import { activeAt, isPaid } from '../moderation/sanctions.enforce.js';
import { outboxBackoffMs } from '../notifications/telegram-outbox.js';
import { gameImagePng, plainGamePng, stampPng } from '../seo/game-images.js';
import { checkField, gameTexts } from '../text-guard/texts.js';
import {
  CHANNEL_REMOVED_TEXT,
  channelPost,
  channelTextProblem,
  type ChannelPost,
} from './channel-post.js';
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
/** Після вичерпаних спроб — знову через добу (або щойно змінився текст). */
export const CHANNEL_REVIVE_MS = 24 * 60 * 60_000;
/** Те саме для прибирання допису чи деталей вікової гри: зайве не має висіти добу. */
export const CHANNEL_REMOVAL_REVIVE_MS = 60 * 60_000;
/** Нових дописів одного майстра за добу (за Києвом). */
export const CHANNEL_DAILY_POSTS = 5;
/** `last_error` публікації без відповіді: допис міг з'явитися, тож сама не повторюється. */
export const OUTCOME_UNKNOWN = 'outcome unknown';
/** `last_error` публікації, що чекає наступної доби. */
export const DAILY_LIMIT = 'daily limit';

const LAST_ERROR_MAX = 255;

type Deps = Pick<AppDeps, 'db' | 'env'>;
/** Скільки видача чекає обкладинку для картки допису, мс. */
const CHANNEL_COVER_BUDGET_MS = 3_000;
/** Видача боту малює картки: потрібні кеш картинок і (у тестах) завантажувач обкладинок. */
type ImageDeps = Deps & Partial<Pick<AppDeps, 'redis' | 'coverLoader'>>;
type PostRow = typeof channelPosts.$inferSelect;
type PostPatch = Partial<typeof channelPosts.$inferInsert>;

const later = (a: Date, b: Date): Date => (a > b ? a : b);
const plus = (d: Date, ms: number): Date => new Date(d.getTime() + ms);

// ---------- бажаний стан ----------

interface Desired {
  post: ChannelPost | null;
  consent: boolean;
  gmUserId: number;
  /** Тексти незакритої гри не дають її показати (решта причин майстру видна й так). */
  problem: 'links' | 'text' | null;
}

/** Чинна згода майстра: прихована із пошуку гра в каналі не показується. */
const consentOf = (g: typeof games.$inferSelect): boolean => g.showInChannel && !g.unlisted;

const NO_CATALOG_REFS = { contentWarningIds: [], lineWarningIds: [], veilWarningIds: [] };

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
    const dto = toGameDto(l, NO_CATALOG_REFS, now);
    const texts = gameTexts(row);
    const textBlocked = alerts.some(
      (a) =>
        a.gameId === row.id &&
        checkField(a.field, texts[a.field as GameTextField] ?? []).verdict === 'block',
    );
    const post = channelPost(
      {
        view: toGameView(dto, row.gmUserId, null, false, now),
        full: dto,
        consent: consentOf(row),
        gmBlocked: gone.has(row.gmUserId) || (isPaid(row.priceUah) && noPaidGms.has(row.gmUserId)),
        dead: row.deadAt !== null,
        textBlocked,
      },
      env.PUBLIC_BASE_URL,
      now,
    );
    out.set(row.id, {
      post,
      consent: consentOf(row),
      gmUserId: row.gmUserId,
      problem:
        row.status === 'finished' || row.status === 'cancelled'
          ? null
          : (channelTextProblem(dto) ?? (textBlocked ? 'text' : null)),
    });
  }
  return out;
}

/** Чи є що робити боту. */
function needsWork(row: PostRow, post: ChannelPost | null): boolean {
  if (row.messageId === null) return post?.open ?? false;
  return post === null || post.hash !== row.contentHash;
}

/**
 * Зміна рядка під бажаний стан; `null` — усе вже так. Виданий боту рядок не чіпаємо. Канал у
 * налаштуваннях змінили: гра, що набирає, публікується в новому, а старий допис забуваємо (решта
 * ігор живуть у старому).
 */
function transition(row: PostRow, d: Desired, channelId: string, now: Date): PostPatch | null {
  if (row.lockedUntil !== null) return null;
  const { post } = d;
  const fresh = { attempts: 0, lastError: null };
  if (row.messageId !== null && row.chatId !== channelId && post?.open) {
    return {
      state: 'pending',
      dirty: true,
      messageId: null,
      chatId: null,
      postedAt: null,
      nextTryAt: now,
      ...fresh,
      ...UNKNOWN_TEXT,
    };
  }
  const need = needsWork(row, post);
  if (row.state === 'failed') {
    if (row.messageId === null && row.lastError === OUTCOME_UNKNOWN) {
      // Згоду знято: позначка лишається (допис може бути в каналі); нова згода — нова спроба.
      return d.consent ? null : { state: 'removed', attempts: 0 };
    }
    if (row.messageId === null && !d.consent) return { state: 'removed', ...fresh };
    // Прибрати зайве — одразу, навіть якщо не вдавалося правити; новий текст — нова спроба.
    const removal = row.messageId !== null && post === null && row.lastAction !== 'delete';
    const changed = post !== null && post.baseHash !== row.attemptHash;
    if (need && !removal && !changed && row.nextTryAt > now) return null;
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
  // Новий текст (зокрема піднятий вік) не успадковує витрачених спроб старого.
  const changed = row.messageId !== null && post !== null && post.baseHash !== row.attemptHash;
  const attempts = changed && row.attempts > 0 ? { attempts: 0 } : {};
  if (keep && row.state === state && !('attempts' in attempts)) return null;
  return { state, ...(keep ? {} : { nextTryAt: due }), ...attempts };
}

/** Звіряє рядки зазначених ігор із бажаним станом. */
async function reconcileGames(deps: Deps, ids: number[], now: Date): Promise<void> {
  if (ids.length === 0) return;
  const { db } = deps;
  const channelId = deps.env.TELEGRAM_GAMES_CHANNEL_ID;
  if (!channelId) return;
  const desired = await desiredPosts(deps, ids, now);
  const known = await db.select().from(channelPosts).where(inArray(channelPosts.gameId, ids));
  const rowOf = new Map(known.map((r) => [r.gameId, r]));
  let failure: unknown;
  for (const [gameId, d] of desired) {
    try {
      const row = rowOf.get(gameId);
      if (row ? !transition(row, d, channelId, now) : !d.consent) continue;
      await inReadCommitted(db, async (tx) => {
        if (!row) {
          await tx
            .insert(channelPosts)
            .values({ gameId, nextTryAt: now })
            .onDuplicateKeyUpdate({ set: { gameId: sql`${channelPosts.gameId}` } });
        }
        const locked = await lockRow(tx, gameId);
        // Під блокуванням рядка — свіжий стан гри: застаріле рішення не затирає новішого.
        const actual = (await desiredPosts(inTx(deps, tx), [gameId], now)).get(gameId);
        const patch = locked && actual && transition(locked, actual, channelId, now);
        if (patch) {
          if (locked.messageId !== null && patch.messageId === null) {
            logger.warn({ gameId }, 'telegram channel: channel changed, old post forgotten');
          }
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

const inReadCommitted = <T>(db: Db, run: (tx: Tx) => Promise<T>): Promise<T> =>
  retryDeadlock(() => db.transaction(run, { isolationLevel: 'read committed' }));

/** Ті самі читання в транзакції. */
const inTx = (deps: Deps, tx: Tx): Deps => ({ env: deps.env, db: tx as unknown as Db });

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
const CLOSED: SQL = inArray(games.status, ['draft', 'finished', 'cancelled']);

/**
 * Періодичне звірення каналу з іграми (раз на 2 хв): змін багато (склад, бани, тривоги, вік,
 * детектор «мертвих»), і жоден їхній запис про канал знати не мусить. Обмежені вибірки: дописи,
 * які вже не можна показувати (поза чергою); нові ігри зі згодою; решта — по колу, найдавніше
 * звірені першими, двома колами: ігри, що тривають, і закриті (їх дедалі більше, а майстра можуть
 * заблокувати й пізніше) — друге перше не затримує.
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
          eq(games.unlisted, true),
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
        eq(games.unlisted, false),
        RECRUITS,
        isNotNull(games.publishedAt),
        openGamePredicate(now),
        isNull(channelPosts.gameId),
      ),
    )
    .orderBy(desc(games.id))
    .limit(limit);
  const round = (where: SQL | undefined) =>
    posts()
      .where(where)
      .orderBy(asc(channelPosts.checkedAt), asc(channelPosts.gameId))
      .limit(limit);
  const active = await round(
    and(
      or(RECRUITS, eq(games.status, 'paused')),
      or(
        ne(channelPosts.state, 'removed'),
        and(eq(games.showInChannel, true), eq(games.unlisted, false), RECRUITS),
      ),
    ),
  );
  const closed = await round(and(CLOSED, ne(channelPosts.state, 'removed')));
  const ids = [...new Set([...unwanted, ...added, ...active, ...closed].map((r) => r.id))];
  await reconcileGames(deps, ids, now);
}

/** Звірення ігор одразу після зміни; збій лише в журнал (надолужить періодичне). */
export async function syncChannelPost(
  deps: Deps,
  gameIds: number | number[],
  now: Date = new Date(),
): Promise<void> {
  const ids = [gameIds].flat();
  if (!deps.env.TELEGRAM_GAMES_CHANNEL_ID || ids.length === 0) return;
  try {
    // Більшість ігор каналу не стосується.
    const rows = await deps.db
      .select({ id: games.id })
      .from(games)
      .leftJoin(channelPosts, eq(channelPosts.gameId, games.id))
      .where(
        and(
          inArray(games.id, ids),
          or(eq(games.showInChannel, true), isNotNull(channelPosts.gameId)),
        ),
      );
    await reconcileGames(
      deps,
      rows.map((r) => r.id),
      now,
    );
  } catch (err) {
    logger.error({ err, gameIds: ids }, 'telegram channel: sync failed');
  }
}

/** Стан допису для майстра; `null` — допису немає й не буде (причина — видна майстру: набір тощо). */
export async function channelPostDto(
  deps: Deps,
  gameId: number,
): Promise<GameChannelPostDto | null> {
  const [row] = await deps.db.select().from(channelPosts).where(eq(channelPosts.gameId, gameId));
  const unknown = row?.messageId === null && row.lastError === OUTCOME_UNKNOWN;
  // Вимкнений канал дописів не обіцяє, але й наявних не приховує.
  const d = deps.env.TELEGRAM_GAMES_CHANNEL_ID
    ? (await desiredPosts(deps, [gameId], new Date())).get(gameId)
    : undefined;
  const problem = d?.consent ? d.problem : null;
  if (!unknown && (!row || row.messageId === null) && problem) {
    return { state: 'blocked', reason: problem, url: null };
  }
  if (!row || (row.state === 'removed' && !unknown)) return null;
  const reason = ((): GameChannelPostReason | null => {
    if (unknown) return 'unknown';
    if (row.state === 'failed') return 'error';
    if (row.state === 'removing') return problem;
    return row.state === 'pending' && row.lastError === DAILY_LIMIT ? 'limit' : null;
  })();
  return {
    state: row.state === 'removed' ? 'failed' : row.state,
    ...(reason ? { reason } : {}),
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
  const rows = await tx
    .select()
    .from(channelPosts)
    .where(lt(channelPosts.lockedUntil, now))
    .for('update', { skipLocked: true });
  for (const row of rows) {
    const { gameId } = row;
    let patch: PostPatch = {};
    if (row.messageId === null && row.lastAction === 'send') {
      logger.warn({ gameId }, 'telegram channel: post outcome unknown (lock expired)');
      patch = { state: 'failed', dirty: false, lastError: OUTCOME_UNKNOWN };
    } else if (row.attempts >= CHANNEL_MAX_ATTEMPTS) {
      logger.warn({ gameId, action: row.lastAction }, 'telegram channel: gave up (lock expired)');
      patch = givenUp(row.lastAction, 'lock expired', now, await hidesDetails(tx, gameId));
    }
    await tx
      .update(channelPosts)
      .set({ ...patch, ...UNLOCKED, ...UNKNOWN_TEXT })
      .where(eq(channelPosts.gameId, gameId));
  }
}

/** Спроби вичерпано. `hides` — правка вікової гри: у каналі можуть висіти її деталі. */
const givenUp = (
  action: PostRow['lastAction'],
  lastError: string,
  now: Date,
  hides: boolean,
): PostPatch => ({
  state: 'failed',
  dirty: false,
  nextTryAt: plus(
    now,
    action === 'delete' || (action === 'edit' && hides)
      ? CHANNEL_REMOVAL_REVIVE_MS
      : CHANNEL_REVIVE_MS,
  ),
  lastError,
});

/** Вікова гра: її правка прибирає з каналу деталі. */
async function hidesDetails(tx: Tx, gameId: number): Promise<boolean> {
  const [g] = await tx
    .select({ ageRating: games.ageRating })
    .from(games)
    .where(eq(games.id, gameId));
  return g !== undefined && g.ageRating !== 'none';
}

/** Доба межі — календарна за Києвом. */
const limitDay = (d: Date): string => localDate(d, DEFAULT_TIMEZONE);

/** Лічильник публікацій гри за сьогодні з урахуванням нової. */
function countPost(row: PostRow, now: Date): Pick<PostRow, 'dayPosts' | 'dayStartedAt'> {
  const today = row.dayStartedAt !== null && limitDay(row.dayStartedAt) === limitDay(now);
  return { dayPosts: today ? row.dayPosts + 1 : 1, dayStartedAt: now };
}

/** Початок наступної доби за Києвом. */
function nextDay(now: Date): Date {
  const { year, month, day } = toZoned(now, DEFAULT_TIMEZONE);
  return zonedToUtc(
    { ...fromDayNumber(dayNumber(year, month, day) + 1), hour: 0, minute: 0 },
    DEFAULT_TIMEZONE,
  );
}

/** Коли майстер зможе опублікувати ще; `null` — уже може. Рядок майстра під X-блокуванням. */
async function dailyLimitUntil(tx: Tx, gmUserId: number, now: Date): Promise<Date | null> {
  const rows = await tx
    .select({ n: channelPosts.dayPosts, from: channelPosts.dayStartedAt })
    .from(channelPosts)
    .innerJoin(games, eq(games.id, channelPosts.gameId))
    .where(
      and(
        eq(games.gmUserId, gmUserId),
        gt(channelPosts.dayPosts, 0),
        // Із запасом на добу 25 годин; точно — за датою нижче.
        gt(channelPosts.dayStartedAt, plus(now, -26 * 60 * 60_000)),
      ),
    );
  const total = rows.reduce(
    (sum, r) => (r.from && limitDay(r.from) === limitDay(now) ? sum + r.n : sum),
    0,
  );
  return total < CHANNEL_DAILY_POSTS ? null : nextDay(now);
}

/** X на рядки майстрів (за зростанням id): добову межу двоє ботів рахують по черзі. */
async function lockGms(tx: Tx, gameIds: number[]): Promise<void> {
  const gms = await tx
    .selectDistinct({ id: games.gmUserId })
    .from(games)
    .where(inArray(games.id, gameIds));
  await tx
    .select({ id: users.id })
    .from(users)
    .where(
      inArray(
        users.id,
        gms.map((g) => g.id),
      ),
    )
    .orderBy(asc(users.id))
    .for('update');
}

/**
 * Видає боту завдання одною транзакцією: `FOR UPDATE SKIP LOCKED` і лок не дають видати рядок
 * двічі. Дія й текст рахуються вже під блокуванням рядка з поточної гри, тож щойно відкликана
 * згода, деталі гри з піднятим віком чи закриття не публікуються, навіть якщо звірення ще не було. Добова межа
 * майстра рахується під блокуванням його рядка. Канал вимкнено — нічого.
 */
export async function claimChannelPosts(
  deps: ImageDeps,
  body: unknown,
  now: Date = new Date(),
): Promise<ChannelPostItem[]> {
  const { limit } = channelClaimSchema.parse(body ?? {});
  const channelId = deps.env.TELEGRAM_GAMES_CHANNEL_ID;
  if (!channelId) return [];
  /** Картки для завдань: малюються вже після транзакції (обкладинка — зовнішнє завантаження). */
  const cards = new Map<ChannelPostItem, PublicGameDto | { stamp: string }>();
  const items = await inReadCommitted(deps.db, async (tx) => {
    await releaseExpired(tx, now);
    const rows = await tx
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
    if (rows.length === 0) return [];
    const toSend = rows.filter((r) => r.messageId === null).map((r) => r.gameId);
    if (toSend.length > 0) await lockGms(tx, toSend);
    const desired = await desiredPosts(
      inTx(deps, tx),
      rows.map((r) => r.gameId),
      now,
    );
    const items: ChannelPostItem[] = [];
    for (const row of rows) {
      const { gameId, messageId } = row;
      const d = desired.get(gameId);
      const post = d?.post ?? null;
      const set = (patch: PostPatch) =>
        tx.update(channelPosts).set(patch).where(eq(channelPosts.gameId, gameId));
      const lock = { lockedUntil: plus(now, CHANNEL_LOCK_MS), attempts: row.attempts + 1 };
      if (!needsWork(row, post)) {
        await set({
          state: messageId === null ? 'removed' : 'posted',
          dirty: false,
          attempts: 0,
          lastError: null,
        });
      } else if (messageId !== null) {
        const chatId = row.chatId ?? channelId;
        const action = post === null ? 'delete' : 'edit';
        await set({
          ...lock,
          state: post === null ? 'removing' : 'posted',
          lastAction: action,
          contentHash: post?.hash ?? null,
          baseHash: post?.baseHash ?? null,
          attemptHash: post?.baseHash ?? null,
        });
        const item: ChannelPostItem = {
          gameId,
          chatId,
          action,
          messageId,
          text: post?.text ?? CHANNEL_REMOVED_TEXT,
          ...(post?.linked ? { linked: post.linked } : {}),
          kind: row.kind,
        };
        items.push(item);
        // Допис-картинка: нова картка гри, а без неї — нейтральний напис замість старої картки
        // (деталі закритої чи вікової гри не мають лишатися на картинці).
        if (row.kind === 'photo') {
          cards.set(item, post?.card ?? { stamp: post?.stamp ?? CHANNEL_REMOVED_TEXT });
        }
      } else if (d && post !== null) {
        const until = await dailyLimitUntil(tx, d.gmUserId, now);
        if (until) {
          await set({ state: 'pending', nextTryAt: until, lastError: DAILY_LIMIT });
          continue;
        }
        await set({
          ...lock,
          ...countPost(row, now),
          state: 'pending',
          chatId: channelId,
          lastAction: 'send',
          contentHash: post.hash,
          baseHash: post.baseHash,
          attemptHash: post.baseHash,
        });
        const item: ChannelPostItem = {
          gameId,
          chatId: channelId,
          action: 'send',
          messageId,
          text: post.text,
          ...(post.linked ? { linked: post.linked } : {}),
          kind: post.card ? 'photo' : 'text',
        };
        items.push(item);
        if (post.card) cards.set(item, post.card);
      }
    }
    return items;
  });
  return Promise.all(items.map((item) => withImage(deps, item, cards.get(item))));
}

/**
 * Картинка завдання: картка гри (з обкладинкою як тлом) чи нейтральний напис. Не вдалося
 * намалювати — нова публікація йде текстом, правка — лише підписом.
 */
async function withImage(
  deps: ImageDeps,
  item: ChannelPostItem,
  card: PublicGameDto | { stamp: string } | undefined,
): Promise<ChannelPostItem> {
  if (!card) return item;
  if ('stamp' in card) return { ...item, image: stampPng(card.stamp).toString('base64') };
  const { redis } = deps;
  try {
    // Обкладинка — щонайбільше 3 с: повільний хост майстра не затримає видачу боту.
    const png = redis
      ? await gameImagePng({ ...deps, redis }, 'og', card, CHANNEL_COVER_BUDGET_MS)
      : plainGamePng(card, deps.env.PUBLIC_BASE_URL);
    return { ...item, image: png.toString('base64') };
  } catch (err) {
    logger.error({ err, gameId: item.gameId }, 'telegram channel: card image failed');
    try {
      // Стара картка не лишається: хоч без обкладинки, але нова.
      return { ...item, image: plainGamePng(card, deps.env.PUBLIC_BASE_URL).toString('base64') };
    } catch {
      return item.action === 'send' ? { ...item, kind: 'text' } : item;
    }
  }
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
  const { action, messageId, kind } = channelSentSchema.parse(body);
  await deps.db.transaction(async (tx) => {
    const row = await lockRow(tx, gameId);
    if (!row) throw new AppError(404, 'NOT_FOUND');
    const done = { dirty: false, attempts: 0, lastError: null, ...UNLOCKED };
    let patch: PostPatch | null = null;
    if (action === 'send') {
      if (row.messageId === messageId) return;
      if (row.messageId !== null) {
        // Обидва — для ручного прибирання першого; далі ведемо новий.
        logger.warn(
          { gameId, messageId: row.messageId, secondMessageId: messageId },
          'telegram channel: second post of the same game',
        );
      }
      patch = {
        state: 'posted',
        messageId,
        kind: kind ?? 'text',
        postedAt: now,
        editedAt: now,
        ...done,
      };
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
 * спроб; далі чи остаточна — `failed`, і звірення спробує за добу (прибирання й правка вікової гри — за годину).
 * `uncertain` публікація сама не повторюється (майстер може вимкнути й увімкнути показ); запізнілий
 * звіт, що вона таки не вийшла, знімає невідомість. Канал недосяжний — чекають дописи цього ж чату.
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
  const handled = await deps.db.transaction(async (tx) => {
    const row = await lockRow(tx, gameId);
    if (!row) throw new AppError(404, 'NOT_FOUND');
    const uncertain = input.action === 'send' && input.uncertain === true;
    const resolves =
      input.action === 'send' &&
      !uncertain &&
      row.messageId === null &&
      row.lastError === OUTCOME_UNKNOWN;
    // Запізнілий звіт: рядок уже не виданий або виданий з іншою дією.
    if (row.lastAction !== input.action || (row.lockedUntil === null && !resolves)) return null;
    const freed = input.action === 'send' && !uncertain && row.dayPosts > 0;
    const base = {
      ...UNLOCKED,
      ...UNKNOWN_TEXT,
      // Публікації не було — до добової межі не рахується.
      ...(freed ? { dayPosts: row.dayPosts - 1 } : {}),
      ...(resolves ? { state: 'pending' as const, dirty: true } : {}),
    };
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
    } else if (uncertain) {
      logger.warn({ gameId }, 'telegram channel: post outcome unknown');
      patch = { ...base, state: 'failed', dirty: false, lastError: OUTCOME_UNKNOWN };
    } else if (input.retryable && row.attempts < CHANNEL_MAX_ATTEMPTS) {
      const delay = input.channelUnreachable
        ? CHANNEL_UNREACHABLE_MS
        : outboxBackoffMs(Math.max(1, row.attempts));
      patch = { ...base, nextTryAt: retryAt(delay), lastError };
    } else {
      logger.warn({ gameId, action: input.action }, 'telegram channel: gave up');
      const hides = await hidesDetails(tx, gameId);
      patch = { ...base, ...givenUp(input.action, lastError, now, hides) };
    }
    await tx.update(channelPosts).set(patch).where(eq(channelPosts.gameId, gameId));
    return { chatId: row.chatId, freed };
  });
  if (handled?.freed) await reviveLimited(deps, gameId, now);
  const chatId = handled?.chatId ?? null;
  if (input.channelUnreachable && chatId !== null) {
    const until = plus(now, CHANNEL_UNREACHABLE_MS);
    const sameChat = or(
      and(isNotNull(channelPosts.messageId), eq(channelPosts.chatId, chatId)),
      // Нові дописи підуть у канал із налаштувань.
      chatId === deps.env.TELEGRAM_GAMES_CHANNEL_ID ? isNull(channelPosts.messageId) : undefined,
    );
    await deps.db
      .update(channelPosts)
      .set({ nextTryAt: until, lastError: 'channel unreachable' })
      .where(
        and(
          eq(channelPosts.dirty, true),
          isNull(channelPosts.lockedUntil),
          lt(channelPosts.nextTryAt, until),
          sameChat,
        ),
      );
  }
  if (input.messageGone || input.action === 'send') await syncChannelPost(deps, gameId, now);
}

/** Місце в добовій межі звільнилося: інші ігри цього ж майстра, що чекали, — знову в черзі. */
async function reviveLimited(deps: Deps, gameId: number, now: Date): Promise<void> {
  const { db } = deps;
  const [game] = await db.select({ gm: games.gmUserId }).from(games).where(eq(games.id, gameId));
  if (!game) return;
  await db
    .update(channelPosts)
    .set({ nextTryAt: now, lastError: null })
    .where(
      and(
        eq(channelPosts.dirty, true),
        eq(channelPosts.lastError, DAILY_LIMIT),
        isNull(channelPosts.lockedUntil),
        inArray(
          channelPosts.gameId,
          db.select({ id: games.id }).from(games).where(eq(games.gmUserId, game.gm)),
        ),
      ),
    );
}
