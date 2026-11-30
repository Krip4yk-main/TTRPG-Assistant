import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { BAN_WIPE_AFTER_APPEAL_DAYS } from '@nri/shared';
import type { Tx } from '../applications/applications.rules.js';
import type { Db } from '../db/client.js';
import {
  notifications,
  sanctionAppeals,
  sanctions,
  telegramOutbox,
  users,
} from '../db/schema/index.js';
import { banWipeAt } from './ban-wipe.rules.js';

const BATCH = 200;
const DAY_MS = 86_400_000;

/** Рядок черги Telegram каже дату стирання (`params.wipeAt`). */
export const IS_WIPE_MESSAGE = sql<boolean>`JSON_CONTAINS_PATH(${telegramOutbox.params}, 'one', '$.wipeAt') = 1`;

/**
 * Скасовує ще не надіслані повідомлення з датою стирання: за санкцією чи (без неї) за всіма.
 * Підзапит в UPDATE читає поточні рядки, а не знімок транзакції.
 */
export async function cancelWipeMessages(
  tx: Tx,
  userId: number,
  sanctionId?: number,
): Promise<void> {
  const about = tx
    .select({ id: notifications.id })
    .from(notifications)
    .where(
      and(
        eq(notifications.userId, userId),
        eq(notifications.entityType, 'sanction'),
        sanctionId === undefined ? undefined : eq(notifications.entityId, sanctionId),
      ),
    );
  await tx
    .update(telegramOutbox)
    .set({ status: 'failed', lockedUntil: null, lastError: 'cancelled' })
    .where(
      and(
        eq(telegramOutbox.userId, userId),
        eq(telegramOutbox.status, 'pending'),
        IS_WIPE_MESSAGE,
        inArray(telegramOutbox.notificationId, about),
      ),
    );
}

/**
 * Дати стирання для повідомлень, що видаються боту зараз: id сповіщення → дата, порахована від
 * цієї миті. Немає в мапі — вже не актуальне (бан знято, інший період, є новіше попередження).
 */
export async function currentWipeDates(
  tx: Db | Tx,
  notificationIds: number[],
  now: Date,
): Promise<Map<number, Date>> {
  if (notificationIds.length === 0) return new Map();
  const rows = await tx
    .select({
      id: notifications.id,
      type: notifications.type,
      startsAt: sanctions.startsAt,
      wipeNotifiedAt: sanctions.wipeNotifiedAt,
      wipeNoticeId: sanctions.wipeNoticeId,
      decidedAt: sanctionAppeals.decidedAt,
    })
    .from(notifications)
    .innerJoin(sanctions, eq(sanctions.id, notifications.entityId))
    .innerJoin(users, eq(users.id, sanctions.userId))
    .leftJoin(sanctionAppeals, eq(sanctionAppeals.sanctionId, sanctions.id))
    .where(
      and(
        inArray(notifications.id, notificationIds),
        eq(notifications.entityType, 'sanction'),
        eq(sanctions.type, 'global_ban'),
        isNull(sanctions.endsAt),
        isNull(sanctions.liftedAt),
        eq(users.isBanned, true),
        eq(users.role, 'user'),
        NOTICE_CURRENT,
      ),
    );
  const out = new Map<number, Date>();
  for (const r of rows) {
    if (r.type === 'sanction.imposed' && r.wipeNoticeId !== r.id) continue;
    const from = r.wipeNotifiedAt ?? now;
    const end = banWipeAt({ startsAt: r.startsAt, wipeNotifiedAt: from })!.getTime();
    const decided = r.decidedAt ? r.decidedAt.getTime() + BAN_WIPE_AFTER_APPEAL_DAYS * DAY_MS : 0;
    out.set(r.id, new Date(Math.max(end, decided)));
  }
  return out;
}

/** Попередження про стирання стосується саме цього періоду бану. */
export const NOTICE_CURRENT = sql<boolean>`(${sanctions.wipeBanEpoch} <=> ${users.banEpoch})`;

/**
 * Запам'ятовує попередження (рядок користувача під X). Є повідомлення в черзі Telegram — строк
 * почнеться, коли його доставлено чи доставити вже неможливо (`settleWipeNotices`); немає — одразу
 * (дату показує екран бану).
 */
export async function recordWipeNotice(
  tx: Tx,
  sanctionId: number,
  userId: number,
  notificationId: number | null,
  now: Date,
): Promise<void> {
  const [u] = await tx.select({ epoch: users.banEpoch }).from(users).where(eq(users.id, userId));
  const queued =
    notificationId === null
      ? []
      : await tx
          .select({ id: telegramOutbox.id })
          .from(telegramOutbox)
          .where(eq(telegramOutbox.notificationId, notificationId));
  await tx
    .update(sanctions)
    .set({
      wipeBanEpoch: u!.epoch,
      wipeNoticeId: queued.length ? notificationId : null,
      wipeNotifiedAt: queued.length ? null : now,
    })
    .where(eq(sanctions.id, sanctionId));
}

/** Скидає попередження незнятих банів (і ще не надіслані): строк почнеться з нового (роль змінилась). */
export async function resetWipeNotices(tx: Tx, userId: number): Promise<void> {
  await tx
    .update(sanctions)
    .set({ wipeBanEpoch: null, wipeNoticeId: null, wipeNotifiedAt: null })
    .where(
      and(
        eq(sanctions.userId, userId),
        eq(sanctions.type, 'global_ban'),
        isNull(sanctions.liftedAt),
      ),
    );
  await cancelWipeMessages(tx, userId);
}

/**
 * Починає строк для попереджень, доля яких у Telegram вирішена: надіслано або остаточно не
 * надіслано (чат недосяжний чи відв'язаний, відмова Telegram) — момент зміни рядка черги; рядка вже
 * немає — зараз. Ще в черзі (тимчасові збої повторюються без кінця) — чекаємо.
 */
export async function settleWipeNotices(db: Db, now: Date): Promise<number> {
  let settled = 0;
  for (let after = 0; ;) {
    const rows = await db
      .select({
        id: sanctions.id,
        noticeId: sanctions.wipeNoticeId,
        status: telegramOutbox.status,
        at: telegramOutbox.updatedAt,
      })
      .from(sanctions)
      .leftJoin(telegramOutbox, eq(telegramOutbox.notificationId, sanctions.wipeNoticeId))
      .where(
        and(
          isNull(sanctions.wipeNotifiedAt),
          isNull(sanctions.liftedAt),
          sql`${sanctions.wipeNoticeId} IS NOT NULL`,
          sql`${sanctions.id} > ${after}`,
        ),
      )
      .orderBy(asc(sanctions.id))
      .limit(BATCH);
    for (const r of rows) {
      if (r.status === 'pending') continue;
      const [res] = await db
        .update(sanctions)
        .set({ wipeNotifiedAt: r.at ?? now })
        .where(
          and(
            eq(sanctions.id, r.id),
            eq(sanctions.wipeNoticeId, r.noticeId!),
            isNull(sanctions.wipeNotifiedAt),
          ),
        );
      settled += res.affectedRows;
    }
    if (rows.length < BATCH) return settled;
    after = rows[rows.length - 1]!.id;
  }
}
