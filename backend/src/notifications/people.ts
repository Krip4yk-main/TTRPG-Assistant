import { and, eq, gt, inArray, max, sql } from 'drizzle-orm';
import type { NotificationActor, NotificationParams } from '@nri/shared';
import type { Db } from '../db/client.js';
import type { Tx } from '../applications/applications.rules.js';
import { notifications, telegramOutbox, users } from '../db/schema/index.js';

/**
 * Люди в збережених параметрах сповіщень (`notifications.payload`, `telegram_outbox.params`):
 * `actor`, `ratee`, `absentees` — знімок ніка на момент створення. Видалений акаунт (План 31) за
 * кожного читання ховається, тож відновлення повертає все без змін; стирання прибирає і сам знімок
 * (на місці людини лишається `null`).
 */
const peopleOf = (p: NotificationParams): NotificationActor[] =>
  [p.actor, p.ratee, ...(p.absentees ?? [])].filter((x): x is NotificationActor => !!x);

function withoutPeople(p: NotificationParams, hidden: ReadonlySet<string>): NotificationParams {
  const gone = (x: NotificationActor | null | undefined) => !x || hidden.has(x.publicId);
  const out = { ...p };
  if (out.actor && gone(out.actor)) out.actor = null;
  if ('ratee' in out && gone(out.ratee)) delete out.ratee;
  if (out.absentees) out.absentees = out.absentees.filter((x) => !gone(x));
  return out;
}

/** Параметри без видалених людей; один запит на весь список (без людей — жодного). */
export async function maskDeletedPeople(
  db: Db | Tx,
  list: NotificationParams[],
): Promise<NotificationParams[]> {
  const ids = [...new Set(list.flatMap((p) => peopleOf(p).map((x) => x.publicId)))];
  const deleted = ids.length
    ? await db
        .select({ publicId: users.publicId })
        .from(users)
        .where(and(inArray(users.publicId, ids), eq(users.status, 'deleted')))
    : [];
  const hidden = new Set(deleted.map((r) => r.publicId));
  return list.map((p) => withoutPeople(p, hidden));
}

const UPDATE_BATCH = 500;

export interface StoredPerson {
  notifications: number[];
  outbox: number[];
}

/** Межі першого пошуку: найбільші id обох таблиць. */
export interface StoredIds {
  notifications: number;
  outbox: number;
}

export async function lastStoredIds(db: Db): Promise<StoredIds> {
  const [n] = await db.select({ id: max(notifications.id) }).from(notifications);
  const [o] = await db.select({ id: max(telegramOutbox.id) }).from(telegramOutbox);
  return { notifications: n?.id ?? 0, outbox: o?.id ?? 0 };
}

/**
 * Рядки (чужі сповіщення), де збережено цю людину: звичайне читання, поза транзакцією. `after` —
 * лише рядки з більшими id (повторний пошук не читає обидві таблиці вдруге).
 */
export async function findStoredPerson(
  db: Db,
  publicId: string,
  after: StoredIds = { notifications: 0, outbox: 0 },
): Promise<StoredPerson> {
  const pattern = `%"${publicId}"%`;
  const inNotifications = await db
    .select({ id: notifications.id })
    .from(notifications)
    .where(
      and(gt(notifications.id, after.notifications), sql`${notifications.payload} LIKE ${pattern}`),
    );
  const inOutbox = await db
    .select({ id: telegramOutbox.id })
    .from(telegramOutbox)
    .where(and(gt(telegramOutbox.id, after.outbox), sql`${telegramOutbox.params} LIKE ${pattern}`));
  return { notifications: inNotifications.map((r) => r.id), outbox: inOutbox.map((r) => r.id) };
}

/** Прибирає людину зі знайдених рядків: її об'єкт стає `null`, решта параметрів — як була. */
export async function scrubStoredPerson(
  db: Db | Tx,
  publicId: string,
  found: StoredPerson,
): Promise<void> {
  // MySQL тримає ключі JSON у сталому порядку (за довжиною, далі за байтами): nickname, publicId.
  const person = `\\{"nickname": (null|"([^"\\\\]|\\\\.)*"), "publicId": "${publicId}"\\}`;
  const scrub = (col: typeof notifications.payload | typeof telegramOutbox.params) =>
    sql`CAST(REGEXP_REPLACE(CAST(${col} AS CHAR), ${person}, 'null') AS JSON)`;
  for (let i = 0; i < found.notifications.length; i += UPDATE_BATCH) {
    await db
      .update(notifications)
      .set({ payload: scrub(notifications.payload) })
      .where(inArray(notifications.id, found.notifications.slice(i, i + UPDATE_BATCH)));
  }
  for (let i = 0; i < found.outbox.length; i += UPDATE_BATCH) {
    await db
      .update(telegramOutbox)
      .set({ params: scrub(telegramOutbox.params) })
      .where(inArray(telegramOutbox.id, found.outbox.slice(i, i + UPDATE_BATCH)));
  }
}
