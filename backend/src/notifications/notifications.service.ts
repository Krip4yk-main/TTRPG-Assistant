import { and, asc, count, desc, eq, inArray, isNotNull, isNull, lt, sql } from 'drizzle-orm';
import {
  NOTIFICATION_NEW_EVENT,
  defaultNotificationPrefs,
  notificationLink,
  notificationPrefsInputSchema,
  notificationsQuerySchema,
  SITE_OPTIONAL_CATEGORIES,
  type NotificationCategory,
  type NotificationDto,
  type NotificationPrefsDto,
  type NotificationsPage,
  type NotificationType,
  type ReminderOffset,
  type UnreadCountDto,
} from '@nri/shared';
import type { AppDeps } from '../app.js';
import type { Tx } from '../applications/applications.rules.js';
import type { Db } from '../db/client.js';
import { notificationPrefs, notifications, users } from '../db/schema/index.js';
import { AppError } from '../http/errors.js';
import type { NewNotification } from './recipients.js';
import { maskDeletedPeople } from './people.js';
import { assertLiveUser } from '../users/live-account.js';
import { enqueueTelegram } from './telegram-outbox.js';
import { logger } from '../lib/logger.js';

export type NotificationRow = typeof notifications.$inferSelect;
type DbLike = Db | Tx;

/**
 * Викликається в транзакції, що створила сповіщення (лише нові рядки): ставить рядки
 * `telegram_outbox` (за прив'язкою Telegram і `prefs.telegram`, див. `enqueueTelegram`).
 * Працює ВСЕРЕДИНІ транзакції пачки диспетчера (і транзакції викликача `createNotification`):
 * лише записи через `tx`, без мережевих викликів; помилка тут відкочує всю пачку — диспетчер
 * повторить події поодинці, а подію, що падає й сама, пропустить із `dispatch_error`.
 */
export async function afterNotificationsCreated(
  deps: Pick<AppDeps, 'env'>,
  rows: NotificationRow[],
  tx: DbLike,
): Promise<void> {
  void deps;
  await enqueueTelegram(tx, rows);
}

const isSiteOptional = (c: NotificationCategory): boolean =>
  (SITE_OPTIONAL_CATEGORIES as readonly string[]).includes(c);

/**
 * Вимкнене на сайті (`prefs.site`, План 64; вимикаються лише `SITE_OPTIONAL_CATEGORIES`, напр.
 * «Нагадування», «Ачівки»; «Нові ігри» — вимкнені за замовчуванням): у Telegram категорія
 * увімкнена — сповіщення створюється прихованим на сайті (`siteHidden`, лише для Telegram-копії);
 * вимкнена й там — не створюється взагалі. Один запит, лише якщо є такі категорії.
 */
export async function dropSiteMuted<T extends Pick<NewNotification, 'userId' | 'category'>>(
  tx: DbLike,
  list: T[],
): Promise<(T & { siteHidden?: boolean })[]> {
  const optional = list.filter((n) => isSiteOptional(n.category));
  if (optional.length === 0) return list;
  const rows = await tx
    .select({
      userId: notificationPrefs.userId,
      site: notificationPrefs.site,
      telegram: notificationPrefs.telegram,
    })
    .from(notificationPrefs)
    .where(inArray(notificationPrefs.userId, [...new Set(optional.map((n) => n.userId))]));
  const d = defaultNotificationPrefs();
  const siteDefaults: Record<string, boolean> = d.site;
  const tgDefaults: Record<string, boolean> = d.telegram;
  const prefs = new Map<number, { site: Record<string, boolean>; tg: Record<string, boolean> }>(
    rows.map((r) => [
      r.userId,
      { site: { ...siteDefaults, ...r.site }, tg: { ...tgDefaults, ...r.telegram } },
    ]),
  );
  return list.flatMap((n) => {
    if (!isSiteOptional(n.category)) return [n];
    const p = prefs.get(n.userId) ?? { site: siteDefaults, tg: tgDefaults };
    if (p.site[n.category] !== false) return [n];
    return p.tg[n.category] === false ? [] : [{ ...n, siteHidden: true }];
  });
}

/**
 * Прибирає сповіщення видаленим акаунтам — остання перевірка для всіх шляхів (запити одержувачів
 * теж фільтрують). Під S-блокуванням рядків користувачів (його все одно бере FK вставки):
 * видалення, що йде паралельно, або вже видно, або дочекається коміту сповіщень. Інакше
 * сповіщення, створене видаленому, «вискочило» б після відновлення.
 */
async function dropDeleted<T extends Pick<NewNotification, 'userId'>>(
  tx: DbLike,
  list: T[],
): Promise<T[]> {
  if (list.length === 0) return list;
  const rows = await tx
    .select({ id: users.id, status: users.status })
    .from(users)
    .where(inArray(users.id, [...new Set(list.map((n) => n.userId))]))
    .orderBy(asc(users.id))
    .for('share');
  const deleted = new Set(rows.filter((r) => r.status === 'deleted').map((r) => r.id));
  return deleted.size === 0 ? list : list.filter((n) => !deleted.has(n.userId));
}

const toInsert = (n: NewNotification & { siteHidden?: boolean }) => ({
  siteHidden: n.siteHidden === true,
  eventId: n.eventId,
  userId: n.userId,
  type: n.type,
  category: n.category,
  payload: n.params,
  entityType: n.entityType,
  entityId: n.entityId,
});

/**
 * Вставляє сповіщення з подій і викликає `afterNotificationsCreated` для нових. Трійка
 * (event_id, user_id, category), що вже є, пропускається (UNIQUE + `ON DUPLICATE KEY UPDATE id = id`).
 * Викликати в транзакції, що тримає блокування цих подій.
 */
export async function insertEventNotifications(
  deps: Pick<AppDeps, 'env'>,
  tx: DbLike,
  planned: NewNotification[],
): Promise<NotificationRow[]> {
  const list = await dropDeleted(tx, await dropSiteMuted(tx, planned));
  if (list.length === 0) return [];
  const eventIds = [...new Set(list.map((n) => n.eventId!))];
  const existing = new Set(
    (
      await tx
        .select({ id: notifications.id })
        .from(notifications)
        .where(inArray(notifications.eventId, eventIds))
    ).map((r) => r.id),
  );
  await tx
    .insert(notifications)
    .values(list.map(toInsert))
    .onDuplicateKeyUpdate({ set: { id: sql`${notifications.id}` } });
  const rows = (
    await tx.select().from(notifications).where(inArray(notifications.eventId, eventIds))
  ).filter((r) => !existing.has(r.id));
  await afterNotificationsCreated(deps, rows, tx);
  return rows;
}

/**
 * Одне сповіщення не з події (нагадування, Task 3): `eventId` = null, дедуплікація — на
 * стороні викликача (`reminder_log`). Після коміту викликача — `emitNotificationsNew`. Видаленому
 * акаунту — `null`, нічого не створено.
 */
export async function createNotification(
  deps: Pick<AppDeps, 'env'>,
  tx: DbLike,
  input: Omit<NewNotification, 'eventId'>,
): Promise<NotificationRow | null> {
  // Вимкнене на сайті — приховане (лише для Telegram) чи взагалі без сповіщення (План 64).
  const [kept] = await dropDeleted(tx, await dropSiteMuted(tx, [input]));
  if (!kept) return null;
  const [res] = await tx
    .insert(notifications)
    .values(toInsert({ ...kept, eventId: null }))
    .$returningId();
  const [row] = await tx.select().from(notifications).where(eq(notifications.id, res!.id));
  await afterNotificationsCreated(deps, [row!], tx);
  return row!;
}

/**
 * Як `createNotification`, але для категорій, що вимикаються на сайті (`SITE_OPTIONAL_CATEGORIES`):
 * одержувач вимкнув категорію — `null`, нічого не створено.
 */
export async function createOptionalNotification(
  deps: Pick<AppDeps, 'env'>,
  tx: DbLike,
  input: Omit<NewNotification, 'eventId'>,
): Promise<NotificationRow | null> {
  // Вимкнене на сайті враховує сама `createNotification` (План 64); тут — лише сумісна назва.
  const row = await createNotification(deps, tx, input);
  return row ?? null;
}

/** Пінг `notification.new {id}` у `user:<id>` — лише після коміту; без realtime — нічого. */
export function emitNotificationsNew(
  deps: Pick<AppDeps, 'realtime'>,
  rows: (Pick<NotificationRow, 'id' | 'userId'> & { siteHidden?: boolean })[],
): void {
  if (!deps.realtime) return;
  // Приховане на сайті (лише Telegram-копія) — без пінгу дзвіночка.
  for (const r of rows.filter((x) => !x.siteHidden)) {
    try {
      deps.realtime.toUser(r.userId, NOTIFICATION_NEW_EVENT, { id: r.id });
    } catch (err) {
      logger.error({ err }, 'notification.new emit failed');
    }
  }
}

// ---------- API ----------

/** Сповіщення для API: видалені люди в параметрах приховані (один запит на весь список). */
async function toNotificationDtos(db: DbLike, rows: NotificationRow[]): Promise<NotificationDto[]> {
  const params = await maskDeletedPeople(
    db,
    rows.map((r) => r.payload),
  );
  return rows.map((r, i) => {
    const type = r.type as NotificationType;
    return {
      id: r.id,
      type,
      category: r.category,
      params: params[i]!,
      link: notificationLink(type, params[i]!),
      createdAt: r.createdAt.toISOString(),
      readAt: r.readAt ? r.readAt.toISOString() : null,
    };
  });
}

export async function listNotifications(
  deps: AppDeps,
  userId: number,
  query: unknown,
): Promise<NotificationsPage> {
  const { cursor, limit } = notificationsQuerySchema.parse(query);
  const rows = await deps.db
    .select()
    .from(notifications)
    .where(
      and(
        eq(notifications.userId, userId),
        eq(notifications.siteHidden, false),
        cursor !== undefined ? lt(notifications.id, cursor) : undefined,
      ),
    )
    .orderBy(desc(notifications.id))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  return {
    items: await toNotificationDtos(deps.db, page),
    nextCursor: rows.length > limit ? page[page.length - 1]!.id : null,
  };
}

export async function unreadCount(deps: AppDeps, userId: number): Promise<UnreadCountDto> {
  const [r] = await deps.db
    .select({ n: count() })
    .from(notifications)
    .where(
      and(
        eq(notifications.userId, userId),
        eq(notifications.siteHidden, false),
        isNull(notifications.readAt),
      ),
    );
  return { count: r?.n ?? 0 };
}

/** Позначає своє сповіщення прочитаним (ідемпотентно); чуже чи неіснуюче — 404. */
export async function markRead(
  deps: AppDeps,
  userId: number,
  id: number,
): Promise<NotificationDto> {
  const own = and(eq(notifications.id, id), eq(notifications.userId, userId));
  await deps.db
    .update(notifications)
    .set({ readAt: new Date() })
    .where(and(own, isNull(notifications.readAt)));
  const [row] = await deps.db.select().from(notifications).where(own);
  if (!row) throw new AppError(404, 'NOT_FOUND');
  return (await toNotificationDtos(deps.db, [row]))[0]!;
}

export async function markAllRead(deps: AppDeps, userId: number): Promise<void> {
  await deps.db
    .update(notifications)
    .set({ readAt: new Date() })
    .where(and(eq(notifications.userId, userId), isNull(notifications.readAt)));
}

/** Видаляє своє сповіщення; чуже чи неіснуюче — 404. */
export async function deleteNotification(deps: AppDeps, userId: number, id: number): Promise<void> {
  const [res] = await deps.db
    .delete(notifications)
    .where(and(eq(notifications.id, id), eq(notifications.userId, userId)));
  if (res.affectedRows === 0) throw new AppError(404, 'NOT_FOUND');
}

/** Видаляє всі свої прочитані сповіщення; повертає кількість. */
export async function deleteReadNotifications(
  deps: AppDeps,
  userId: number,
): Promise<{ deleted: number }> {
  const [res] = await deps.db
    .delete(notifications)
    .where(and(eq(notifications.userId, userId), isNotNull(notifications.readAt)));
  return { deleted: res.affectedRows };
}

// ---------- налаштування ----------

/** Налаштування користувача (без рядка — за замовчуванням). */
export async function getPrefs(
  deps: { db: DbLike },
  userId: number,
): Promise<NotificationPrefsDto> {
  const [row] = await deps.db
    .select()
    .from(notificationPrefs)
    .where(eq(notificationPrefs.userId, userId));
  const d = defaultNotificationPrefs();
  if (!row) return d;
  return {
    telegram: { ...d.telegram, ...row.telegram },
    site: { ...d.site, ...(row.site ?? {}) },
    reminderOffsets: row.reminderOffsets as ReminderOffset[],
    quietHours: {
      enabled: row.quietHoursEnabled,
      start: row.quietHoursStart,
      end: row.quietHoursEnd,
    },
  };
}

export async function putPrefs(
  deps: AppDeps,
  userId: number,
  body: unknown,
): Promise<NotificationPrefsDto> {
  const input = notificationPrefsInputSchema.parse(body);
  // Не передані `site`, `quietHours`, `telegram.schedule`, `discovery` (старий клієнт) — лишаються
  // збереженими.
  const current = await getPrefs(deps, userId);
  const telegram = { ...current.telegram, ...stripUndefined(input.telegram) };
  const site = { ...current.site, ...stripUndefined(input.site ?? {}) };
  const quiet = input.quietHours ?? current.quietHours;
  const set = {
    telegram,
    site,
    reminderOffsets: input.reminderOffsets,
    quietHoursEnabled: quiet.enabled,
    quietHoursStart: quiet.start,
    quietHoursEnd: quiet.end,
  };
  await deps.db.transaction(async (tx) => {
    await assertLiveUser(tx, userId);
    await tx
      .insert(notificationPrefs)
      .values({ userId, ...set })
      .onDuplicateKeyUpdate({ set });
  });
  return getPrefs(deps, userId);
}

const stripUndefined = <T extends object>(o: T): { [K in keyof T]: Exclude<T[K], undefined> } =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as {
    [K in keyof T]: Exclude<T[K], undefined>;
  };
