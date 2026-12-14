import { and, asc, eq, gte, inArray, isNull, lt, lte, ne, not, or, sql } from 'drizzle-orm';
import {
  DEFAULT_THEME,
  defaultNotificationPrefs,
  defaultQuietHours,
  isUnmutable,
  POLL_VOTE_VALUES,
  resolveTheme,
  SITE_ONLY_TYPES,
  telegramOutboxClaimSchema,
  telegramOutboxFailedSchema,
  type NotificationCategory,
  type TelegramButton,
  type TelegramOutboxItem,
  type ThemeId,
} from '@nri/shared';
import type { Tx } from '../applications/applications.rules.js';
import type { Db } from '../db/client.js';
import {
  authIdentities,
  games,
  notificationPrefs,
  telegramOutbox,
  users,
} from '../db/schema/index.js';
import { AppError } from '../http/errors.js';
import { logger } from '../lib/logger.js';
import { currentWipeDates, IS_WIPE_MESSAGE } from '../moderation/ban-wipe.notice.js';
import { maskDeletedPeople } from './people.js';
import { isAlwaysUrgent, isUrgent, quietHoursEnd } from './quiet-hours.js';

type DbLike = Db | Tx;

/**
 * Рядок, що чекав на видачу довше (бот лежав, повтори), у тихі години одержувача відкладається до
 * їхнього кінця: свіжі відкладено ще при постановці.
 */
const QUIET_RECHECK_AFTER_MS = 15 * 60_000;

/** Мінімум рядка сповіщення, потрібний для постановки в Telegram-чергу. */
export type OutboxSource = {
  id: number;
  userId: number;
  type: string;
  category: NotificationCategory;
  payload: TelegramOutboxItem['params'];
};

export const OUTBOX_LOCK_MS = 2 * 60_000;
export const OUTBOX_MAX_ATTEMPTS = 5;
const OUTBOX_BACKOFF_BASE_MS = 30_000;
const LAST_ERROR_MAX = 255;
const DAY_MS = 86_400_000;
export const OUTBOX_TTL_DAYS = 30;
/** Не надіслане за добу вже неактуальне (нагадування, кнопки заявки) → `failed 'stale'`. */
export const OUTBOX_STALE_MS = DAY_MS;
const PURGE_BATCH = 1000;

/** Затримка після невдалої спроби №`attempts` (з 1): 30 с · 2^(attempts-1). */
export const outboxBackoffMs = (attempts: number): number =>
  OUTBOX_BACKOFF_BASE_MS * 2 ** (attempts - 1);

/**
 * Кнопки за типом сповіщення: заявка — майстру «Затвердити/Відхилити»; нагадування й нова
 * разова сесія — RSVP (лише учасникам: майстер на власну сесію не відповідає, `recipientIsGm` — без кнопок).
 */
export function buttonsFor(
  n: Pick<OutboxSource, 'type' | 'payload'>,
  recipientIsGm = false,
): TelegramButton[] | null {
  const p = n.payload;
  if (n.type === 'application.created' && p.applicationId !== undefined) {
    return [
      { action: 'approve', applicationId: p.applicationId },
      { action: 'reject', applicationId: p.applicationId },
    ];
  }
  // Нове голосування за час — по рядку кнопок «можу / не можу / якщо треба» на кожен варіант.
  if (n.type === 'poll.created' && p.pollOptions?.length && !recipientIsGm) {
    return p.pollOptions.flatMap((o) =>
      POLL_VOTE_VALUES.map((value): TelegramButton => ({
        action: 'vote',
        optionId: o.id,
        n: o.n,
        value,
      })),
    );
  }
  // Запрошення на заміну (План 74): «Хочу» / «Ні, дякую» / «Більше не кликати».
  if (n.type === 'session.replacement_call' && p.replacementInviteId !== undefined) {
    const inviteId = p.replacementInviteId;
    return (['want', 'no', 'stop'] as const).map((value): TelegramButton => ({
      action: 'replace',
      inviteId,
      value,
    }));
  }
  // Автоматика відмітила сесію проведеною (План 80): майстру — «Не відбулася».
  if ((n.type === 'game.auto_finished' || n.type === 'session.auto_done') && p.sessionId) {
    return [{ action: 'not_held', sessionId: p.sessionId }];
  }
  const rsvpTypes = ['session.reminder', 'session.created', 'session.first_rsvp'];
  if (rsvpTypes.includes(n.type) && p.sessionId !== undefined && !recipientIsGm) {
    return [
      { action: 'rsvp', sessionId: p.sessionId, value: 'going' },
      { action: 'rsvp', sessionId: p.sessionId, value: 'not_going' },
    ];
  }
  return null;
}

/** Каже дату незворотного стирання даних (План 38): категорію не вимкнути, за добу не застаріває. */
const isWipeNotice = (p: OutboxSource['payload']): boolean => p.wipeAt !== undefined;

/** Деактивований акаунт ось-ось зітреться: єдине, що йде деактивованому. */
const isEraseNotice = (kind: string): boolean => kind === 'account.erase_soon';

/** Попередження про стирання: тимчасові збої не остаточні — щогодини тиждень, далі раз на добу. */
const WIPE_RETRY_MAX_MS = 60 * 60_000;
const WIPE_RETRY_DAILY_AFTER_MS = 7 * DAY_MS;
function wipeRetryMs(attempts: number, createdAt: Date, now: Date): number {
  if (now.getTime() - createdAt.getTime() >= WIPE_RETRY_DAILY_AFTER_MS) return DAY_MS;
  return Math.min(WIPE_RETRY_MAX_MS, outboxBackoffMs(attempts));
}
/** Збій нашого тексту, а не доставки: для попередження про стирання — не остаточний. */
const isRenderError = (error: string | undefined) => error?.startsWith('render error') ?? false;

/**
 * Ставить Telegram-повідомлення для нових сповіщень: лише користувачам із Telegram-ідентичністю
 * та ввімкненою категорією (`prefs.telegram[category] !== false`). Два пакетні запити (ідентичності
 * з поясом користувача, налаштування), одна вставка; повтор того самого сповіщення — no-op
 * (UNIQUE notification_id). Лише записи через `tx`, без мережі. Типи лише для сайту
 * (`SITE_ONLY_TYPES`, напр. `tester.report`) у чергу не потрапляють.
 *
 * Тихі години одержувача (`prefs.quietHours`, пояс `users.timezone`): поставлене в них
 * отримує `next_try_at` = їхній кінець (бот забере зранку); термінове (`isUrgent`: сесія
 * ≤ 2 год або ще до кінця тихих годин) — одразу, але `silent` (без звуку; X-Card — завжди зі звуком). Поза тихими годинами / вимкнено — одразу, зі звуком.
 */
export async function enqueueTelegram(
  tx: DbLike,
  rows: OutboxSource[],
  now: Date = new Date(),
): Promise<number> {
  rows = rows.filter((r) => !(SITE_ONLY_TYPES as readonly string[]).includes(r.type));
  if (rows.length === 0) return 0;
  const userIds = [...new Set(rows.map((r) => r.userId))];
  const idents = await tx
    .select({
      userId: authIdentities.userId,
      subject: authIdentities.subject,
      timeZone: users.timezone,
      status: users.status,
    })
    .from(authIdentities)
    .innerJoin(users, eq(users.id, authIdentities.userId))
    .where(and(eq(authIdentities.provider, 'telegram'), inArray(authIdentities.userId, userIds)));
  // Ідентичність видаленого акаунта лишається, але писати йому не можна — крім попередження про
  // стирання.
  const deleted = new Set(idents.filter((i) => i.status === 'deleted').map((i) => i.userId));
  rows = rows.filter((r) => !deleted.has(r.userId) || isEraseNotice(r.type));
  if (idents.length === 0) return 0;
  const chatOf = new Map(idents.map((i) => [i.userId, i.subject]));
  const zoneOf = new Map(idents.map((i) => [i.userId, i.timeZone]));
  const prefRows = await tx
    .select({
      userId: notificationPrefs.userId,
      telegram: notificationPrefs.telegram,
      quietEnabled: notificationPrefs.quietHoursEnabled,
      quietStart: notificationPrefs.quietHoursStart,
      quietEnd: notificationPrefs.quietHoursEnd,
    })
    .from(notificationPrefs)
    .where(inArray(notificationPrefs.userId, [...chatOf.keys()]));
  const defaults = defaultNotificationPrefs().telegram;
  const prefsOf = new Map(prefRows.map((p) => [p.userId, { ...defaults, ...p.telegram }]));
  const quietOf = new Map(
    prefRows.map((p) => [
      p.userId,
      { enabled: p.quietEnabled, start: p.quietStart, end: p.quietEnd },
    ]),
  );
  // Кінець тихих годин на `now` для кожного одержувача (`null` — не тихо).
  const quietEndOf = new Map(
    [...chatOf.keys()].map((userId) => [
      userId,
      quietHoursEnd(
        now,
        quietOf.get(userId) ?? defaultQuietHours(),
        zoneOf.get(userId) ?? 'Europe/Kyiv',
      ),
    ]),
  );
  // Майстри ігор нагадувань: їм — без RSVP-кнопок.
  const reminderGameIds = [
    ...new Set(
      rows.flatMap((r) =>
        (r.type === 'session.reminder' || r.type === 'session.created') &&
        r.payload.gameId !== undefined
          ? [r.payload.gameId]
          : [],
      ),
    ),
  ];
  const gmOf = new Map<number, number>();
  if (reminderGameIds.length > 0) {
    const gameRows = await tx
      .select({ id: games.id, gmUserId: games.gmUserId })
      .from(games)
      .where(inArray(games.id, reminderGameIds));
    for (const g of gameRows) gmOf.set(g.id, g.gmUserId);
  }
  const values = rows.flatMap((r) => {
    const chatId = chatOf.get(r.userId);
    if (chatId === undefined) return [];
    const on = (prefsOf.get(r.userId) ?? defaults)[r.category] !== false;
    if (!on && !isWipeNotice(r.payload) && !isEraseNotice(r.type) && !isUnmutable(r.type)) {
      return [];
    }
    const quietEnd = quietEndOf.get(r.userId) ?? null;
    const urgent = quietEnd !== null && isUrgent(r.type, r.payload, now, quietEnd);
    return [
      {
        notificationId: r.id,
        userId: r.userId,
        chatId,
        kind: r.type,
        params: r.payload,
        buttons: buttonsFor(
          r,
          r.payload.gameId !== undefined && gmOf.get(r.payload.gameId) === r.userId,
        ),
        timeZone: zoneOf.get(r.userId) ?? null,
        nextTryAt: quietEnd !== null && !urgent ? quietEnd : now,
        silent: urgent && !isAlwaysUrgent(r.type),
      },
    ];
  });
  if (values.length === 0) return 0;
  await tx
    .insert(telegramOutbox)
    .values(values)
    .onDuplicateKeyUpdate({ set: { id: sql`${telegramOutbox.id}` } });
  return values.length;
}

const toItem = (r: typeof telegramOutbox.$inferSelect, theme: ThemeId): TelegramOutboxItem => ({
  id: r.id,
  chatId: r.chatId,
  kind: r.kind,
  params: r.params,
  buttons: r.buttons ?? null,
  attempts: r.attempts,
  timeZone: r.timeZone ?? null,
  silent: r.silent,
  theme,
});

/**
 * Видає боту пачку повідомлень, що настали (`pending`, `next_try_at <= now`, без живого локу —
 * зокрема й ті, чий лок прострочено, бо бот «упав»), і ставить `locked_until = now + 2 хв`.
 * Видача рахується спробою (`attempts + 1`): рядок, на якому бот щоразу падає без звіту, не
 * крутиться вічно — після 5 видач він `failed 'lock expired'` (крім попереджень про стирання). Не надіслане за добу —
 * `failed 'stale'`. Рядок, чий `chat_id` уже не є Telegram-ідентичністю користувача, —
 * `failed 'unlinked'` (не видається). Коротка транзакція READ COMMITTED з `FOR UPDATE SKIP LOCKED`: паралельні
 * виклики не отримують той самий рядок. Рядки видаленого акаунта — теж `unlinked`.
 */
export async function claimOutbox(
  deps: { db: Db },
  body: unknown,
  now: Date = new Date(),
): Promise<TelegramOutboxItem[]> {
  const { limit } = telegramOutboxClaimSchema.parse(body ?? {});
  const lockedUntil = new Date(now.getTime() + OUTBOX_LOCK_MS);
  const staleBefore = new Date(now.getTime() - OUTBOX_STALE_MS);
  const idle = () => or(isNull(telegramOutbox.lockedUntil), lt(telegramOutbox.lockedUntil, now));
  return deps.db.transaction(
    async (tx) => {
      // Вичерпані видачі з простроченим локом (бот не звітував) і застарілі — остаточно.
      await tx
        .update(telegramOutbox)
        .set({ status: 'failed', lockedUntil: null, lastError: 'lock expired' })
        .where(
          and(
            eq(telegramOutbox.status, 'pending'),
            gte(telegramOutbox.attempts, OUTBOX_MAX_ATTEMPTS),
            not(IS_WIPE_MESSAGE),
            idle(),
          ),
        );
      await tx
        .update(telegramOutbox)
        .set({ status: 'failed', lockedUntil: null, lastError: 'stale' })
        .where(
          and(
            eq(telegramOutbox.status, 'pending'),
            lt(telegramOutbox.createdAt, staleBefore),
            not(IS_WIPE_MESSAGE),
            idle(),
          ),
        );
      const rows = await tx
        .select()
        .from(telegramOutbox)
        .where(
          and(
            eq(telegramOutbox.status, 'pending'),
            lte(telegramOutbox.nextTryAt, now),
            idle(),
            or(lt(telegramOutbox.attempts, OUTBOX_MAX_ATTEMPTS), IS_WIPE_MESSAGE),
            or(gte(telegramOutbox.createdAt, staleBefore), IS_WIPE_MESSAGE),
          ),
        )
        // FIFO за id (індекс (status, id)): без filesort InnoDB блокує лише видані рядки
        // (LIMIT), а не всі, що настали.
        .orderBy(asc(telegramOutbox.id))
        .limit(limit)
        .for('update', { skipLocked: true });
      if (rows.length === 0) return [];
      // Чат має досі належати користувачу (Telegram відв'язано/перев'язано на інший акаунт —
      // повідомлення не для цього чату) → `failed 'unlinked'`, не видаємо.
      const idents = await tx
        .select({
          userId: authIdentities.userId,
          subject: authIdentities.subject,
          uiTheme: users.uiTheme,
          role: users.role,
          timeZone: users.timezone,
          status: users.status,
        })
        .from(authIdentities)
        .innerJoin(users, eq(users.id, authIdentities.userId))
        .where(
          and(
            eq(authIdentities.provider, 'telegram'),
            inArray(authIdentities.userId, [...new Set(rows.map((r) => r.userId))]),
          ),
        );
      const deleted = new Set(idents.filter((i) => i.status === 'deleted').map((i) => i.userId));
      const mayWrite = (r: { userId: number; kind: string }) =>
        !deleted.has(r.userId) || isEraseNotice(r.kind);
      const chatOf = new Map(idents.map((i) => [i.userId, i.subject]));
      // Голос тексту — дизайн одержувача саме зараз (порожній чи невідомий — дефолт).
      const themeOf = new Map(idents.map((i) => [i.userId, resolveTheme(i.uiTheme, i.role)]));
      const linked = rows.filter((r) => chatOf.get(r.userId) === r.chatId && mayWrite(r));
      // Дата стирання — від цієї видачі; бан уже знято чи попередження замінено — не видаємо.
      const wipeDates = await currentWipeDates(
        tx,
        linked.filter((r) => isWipeNotice(r.params)).map((r) => r.notificationId),
        now,
      );
      const outdated = linked.filter(
        (r) => isWipeNotice(r.params) && !wipeDates.has(r.notificationId),
      );
      const { deferred, silent } = await deferQuiet(
        tx,
        linked.filter(
          (r) =>
            !isWipeNotice(r.params) &&
            now.getTime() - r.createdAt.getTime() > QUIET_RECHECK_AFTER_MS,
        ),
        new Map(idents.map((i) => [i.userId, i.timeZone])),
        now,
      );
      const live = linked.filter((r) => !outdated.includes(r) && !deferred.has(r.id));
      const orphaned = rows.filter((r) => chatOf.get(r.userId) !== r.chatId || !mayWrite(r));
      if (orphaned.length > 0) {
        await tx
          .update(telegramOutbox)
          .set({ status: 'failed', lockedUntil: null, lastError: 'unlinked' })
          .where(
            inArray(
              telegramOutbox.id,
              orphaned.map((r) => r.id),
            ),
          );
      }
      if (outdated.length > 0) {
        await tx
          .update(telegramOutbox)
          .set({ status: 'failed', lockedUntil: null, lastError: 'cancelled' })
          .where(
            inArray(
              telegramOutbox.id,
              outdated.map((r) => r.id),
            ),
          );
      }
      if (live.length === 0) return [];
      await tx
        .update(telegramOutbox)
        .set({ lockedUntil, attempts: sql`${telegramOutbox.attempts} + 1` })
        .where(
          inArray(
            telegramOutbox.id,
            live.map((r) => r.id),
          ),
        );
      // Бот упав без звіту — попередження про стирання повториться із затримкою, а не за 2 хв.
      for (const r of live.filter((x) => isWipeNotice(x.params))) {
        const delay = wipeRetryMs(r.attempts + 1, r.createdAt, now);
        await tx
          .update(telegramOutbox)
          .set({ nextTryAt: new Date(now.getTime() + delay) })
          .where(eq(telegramOutbox.id, r.id));
        if (delay >= DAY_MS) {
          logger.warn({ outboxId: r.id }, 'ban wipe: the notice is undelivered for over a week');
        }
      }
      // Людина, видалена після постановки, у тексті вже не називається.
      const params = await maskDeletedPeople(
        tx,
        live.map((r) => {
          const at = wipeDates.get(r.notificationId);
          return at ? { ...r.params, wipeAt: at.toISOString() } : r.params;
        }),
      );
      return live.map((r, i) =>
        toItem(
          {
            ...r,
            params: params[i]!,
            attempts: r.attempts + 1,
            silent: r.silent || silent.has(r.id),
          },
          themeOf.get(r.userId) ?? DEFAULT_THEME,
        ),
      );
    },
    { isolationLevel: 'read committed' },
  );
}

/**
 * Рядки, чиї одержувачі зараз у тихих годинах: відкладає до їхнього кінця (`deferred`), а термінові
 * й ті, що до кінця тихих годин застаріють, віддає без звуку (`silent`; X-Card — зі звуком).
 */
async function deferQuiet(
  tx: Tx,
  rows: (typeof telegramOutbox.$inferSelect)[],
  zoneOf: ReadonlyMap<number, string>,
  now: Date,
): Promise<{ deferred: Set<number>; silent: Set<number> }> {
  const deferred = new Set<number>();
  const silent = new Set<number>();
  if (rows.length === 0) return { deferred, silent };
  const prefs = await tx
    .select({
      userId: notificationPrefs.userId,
      enabled: notificationPrefs.quietHoursEnabled,
      start: notificationPrefs.quietHoursStart,
      end: notificationPrefs.quietHoursEnd,
    })
    .from(notificationPrefs)
    .where(inArray(notificationPrefs.userId, [...new Set(rows.map((r) => r.userId))]));
  const quietOf = new Map(prefs.map(({ userId, ...q }) => [userId, q]));
  for (const r of rows) {
    const end = quietHoursEnd(
      now,
      quietOf.get(r.userId) ?? defaultQuietHours(),
      zoneOf.get(r.userId) ?? 'Europe/Kyiv',
    );
    if (end === null || isAlwaysUrgent(r.kind)) continue;
    const stale = end.getTime() - r.createdAt.getTime() >= OUTBOX_STALE_MS;
    if (stale || isUrgent(r.kind, r.params, now, end)) {
      silent.add(r.id);
      continue;
    }
    deferred.add(r.id);
    await tx.update(telegramOutbox).set({ nextTryAt: end }).where(eq(telegramOutbox.id, r.id));
  }
  return { deferred, silent };
}

async function existsOr404(db: Db, id: number): Promise<void> {
  const [row] = await db
    .select({ id: telegramOutbox.id })
    .from(telegramOutbox)
    .where(eq(telegramOutbox.id, id));
  if (!row) throw new AppError(404, 'NOT_FOUND');
}

/** Позначає надісланим (ідемпотентно). Невідомий id — 404. */
export async function markOutboxSent(deps: { db: Db }, id: number): Promise<void> {
  await existsOr404(deps.db, id);
  await deps.db
    .update(telegramOutbox)
    .set({ status: 'sent', lockedUntil: null, lastError: null })
    .where(eq(telegramOutbox.id, id));
}

/**
 * Невдала спроба (саму спробу вже зараховано при видачі). `retryable` — повтор через
 * 30 с · 2^(n-1) (не раніше за `retryAfterSec`); якщо видач уже 5 — `failed`. `rateLimited`
 * (Telegram 429) — спроба не рахується (`attempts - 1`), повтор не раніше `retryAfterSec`.
 * Не `retryable` — одразу `failed`. Змінює лише `pending`-рядок (уже надісланий не
 * «псується»). `chatUnreachable` — бот заблоковано / чат не знайдено: інші очікувані й не
 * видані зараз повідомлення цього чату теж `failed` (нові, поставлені пізніше, знову
 * спробуються — користувач міг розблокувати бота).
 */
export async function markOutboxFailed(
  deps: { db: Db },
  id: number,
  body: unknown,
  now: Date = new Date(),
): Promise<void> {
  const input = telegramOutboxFailedSchema.parse(body);
  const lastError = (input.error ?? (input.retryable ? 'retryable error' : 'failed')).slice(
    0,
    LAST_ERROR_MAX,
  );
  await deps.db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(telegramOutbox)
      .where(eq(telegramOutbox.id, id))
      .for('update');
    if (!row) throw new AppError(404, 'NOT_FOUND');
    if (row.status !== 'pending') return;
    // Пізній звіт про попередню видачу: рядок уже видано знову — не чіпаємо.
    if (input.attempt !== undefined && input.attempt !== row.attempts) return;
    if (input.retryable && input.rateLimited) {
      const delay = Math.max(1000, (input.retryAfterSec ?? 0) * 1000);
      await tx
        .update(telegramOutbox)
        .set({
          attempts: Math.max(0, row.attempts - 1),
          nextTryAt: new Date(now.getTime() + delay),
          lockedUntil: null,
          lastError,
        })
        .where(eq(telegramOutbox.id, id));
      return;
    }
    const attempts = Math.max(1, row.attempts);
    if (isWipeNotice(row.params) && (input.retryable || isRenderError(input.error))) {
      const delay = Math.max(
        wipeRetryMs(attempts, row.createdAt, now),
        (input.retryAfterSec ?? 0) * 1000,
      );
      await tx
        .update(telegramOutbox)
        .set({ nextTryAt: new Date(now.getTime() + delay), lockedUntil: null, lastError })
        .where(eq(telegramOutbox.id, id));
      return;
    }
    if (input.retryable && attempts < OUTBOX_MAX_ATTEMPTS) {
      const delay = Math.max(outboxBackoffMs(attempts), (input.retryAfterSec ?? 0) * 1000);
      await tx
        .update(telegramOutbox)
        .set({ nextTryAt: new Date(now.getTime() + delay), lockedUntil: null, lastError })
        .where(eq(telegramOutbox.id, id));
      return;
    }
    await tx
      .update(telegramOutbox)
      .set({ status: 'failed', lockedUntil: null, lastError })
      .where(eq(telegramOutbox.id, id));
    if (!input.retryable && input.chatUnreachable) {
      await tx
        .update(telegramOutbox)
        .set({ status: 'failed', lockedUntil: null, lastError: 'chat unreachable' })
        .where(
          and(
            eq(telegramOutbox.chatId, row.chatId),
            eq(telegramOutbox.status, 'pending'),
            ne(telegramOutbox.id, id),
            or(isNull(telegramOutbox.lockedUntil), lt(telegramOutbox.lockedUntil, now)),
          ),
        );
    }
  });
}

/**
 * Скасовує ще не надіслані Telegram-повідомлення користувача (`failed`, `last_error = reason`)
 * — при відв'язуванні Telegram чи видаленні акаунта, у транзакції виклику. Уже видані боту
 * рядки теж: пізній звіт `sent` лише зафіксує факт, `failed` нічого не змінить.
 */
export async function cancelPendingOutbox(
  tx: DbLike,
  userId: number,
  reason: string,
): Promise<void> {
  await tx
    .update(telegramOutbox)
    .set({ status: 'failed', lockedUntil: null, lastError: reason })
    .where(and(eq(telegramOutbox.userId, userId), eq(telegramOutbox.status, 'pending')));
}

/** Надіслані й невдалі повідомлення, старші 30 днів (за `updated_at`), пачками по 1000. */
export async function purgeTelegramOutbox(
  deps: { db: Db },
  now: Date = new Date(),
): Promise<number> {
  const cutoff = new Date(now.getTime() - OUTBOX_TTL_DAYS * DAY_MS);
  let total = 0;
  for (;;) {
    const [res] = await deps.db
      .delete(telegramOutbox)
      .where(
        and(
          inArray(telegramOutbox.status, ['sent', 'failed']),
          lt(telegramOutbox.updatedAt, cutoff),
        ),
      )
      .limit(PURGE_BATCH);
    total += res.affectedRows;
    if (res.affectedRows < PURGE_BATCH) return total;
  }
}
