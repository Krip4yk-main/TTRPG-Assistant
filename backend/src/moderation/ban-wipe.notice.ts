import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import type { Tx } from '../applications/applications.rules.js';
import type { Db } from '../db/client.js';
import { sanctions, telegramOutbox, users } from '../db/schema/index.js';

const BATCH = 200;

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

/** Скидає попередження незнятих банів: строк почнеться з нового (роль змінилась). */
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
}

/**
 * Починає строк для попереджень, доля яких у Telegram вирішена: надіслано або остаточно не
 * надіслано — момент зміни рядка черги; рядка вже немає — зараз. Ще в черзі — чекаємо.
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
