import { and, asc, eq, gt, inArray, sql } from 'drizzle-orm';
import { isTourReminderDue, parseTour, type TourState } from '@nri/shared';
import type { AppDeps } from '../app.js';
import type { Tx } from '../applications/applications.rules.js';
import { users } from '../db/schema/index.js';
import { logger } from '../lib/logger.js';
import {
  createNotification,
  emitNotificationsNew,
  type NotificationRow,
} from '../notifications/notifications.service.js';

export const TOUR_REMINDER_JOB = 'tour.reminders';
export const TOUR_REMINDER_EVERY_MS = 5 * 60_000;
const BATCH = 200;

/** Ставить позначку «нагадано» і створює сповіщення; викликати під блокуванням рядка людини. */
export async function remindTour(
  deps: Pick<AppDeps, 'env'>,
  tx: Tx,
  userId: number,
  state: TourState,
): Promise<{ state: TourState; row: NotificationRow | null }> {
  const next: TourState = { ...state, reminded: true };
  await tx.update(users).set({ tour: next }).where(eq(users.id, userId));
  const row = await createNotification(deps, tx, {
    userId,
    type: 'tour.reminder',
    category: 'reminders',
    params: {},
    entityType: null,
    entityId: null,
  });
  return { state: next, row };
}

/**
 * Одне нагадування на сайті тому, хто відмовився від навчання, закрив вкладку чи чий показ
 * обірвався без сліду (перехід на іншу сторінку нагадує одразу, `changeTour`)
 * (`isTourReminderDue`); свідомо перенесене — ні. Рівно раз назавжди: позначка `reminded` у стані
 * ставиться під блокуванням рядка разом зі сповіщенням. Повертає, кому створено.
 */
export async function runTourReminders(
  deps: Pick<AppDeps, 'db' | 'env'> & Partial<Pick<AppDeps, 'realtime'>>,
  now: Date,
): Promise<number[]> {
  const { db } = deps;
  const created: NotificationRow[] = [];
  let last = 0;
  for (;;) {
    const rows = await db
      .select({ id: users.id, tour: users.tour })
      .from(users)
      .where(
        and(
          gt(users.id, last),
          eq(users.status, 'active'),
          eq(users.isBanned, false),
          inArray(sql`json_unquote(json_extract(${users.tour}, '$.status'))`, [
            'declined',
            'postponed',
            'active',
          ]),
          sql`json_extract(${users.tour}, '$.reminded') is null`,
        ),
      )
      .orderBy(asc(users.id))
      .limit(BATCH);
    for (const { id, tour } of rows) {
      if (!isTourReminderDue(parseTour(tour), now)) continue;
      try {
        const row = await db.transaction(async (tx) => {
          const [u] = await tx
            .select({ status: users.status, isBanned: users.isBanned, tour: users.tour })
            .from(users)
            .where(eq(users.id, id))
            .for('update');
          const state = parseTour(u?.tour);
          if (u?.status !== 'active' || u.isBanned || !isTourReminderDue(state, now)) return null;
          return (await remindTour(deps, tx, id, state!)).row;
        });
        if (row) created.push(row);
      } catch (err) {
        // Наступний прогін повторить (позначка відкотилась разом зі сповіщенням).
        logger.error({ err }, `tour reminder: user ${id} failed`);
      }
    }
    if (rows.length < BATCH) break;
    last = rows[rows.length - 1]!.id;
  }
  emitNotificationsNew(deps, created);
  return created.map((r) => r.userId);
}
