import { and, eq, inArray, sql } from 'drizzle-orm';
import { toZoned } from '@nri/shared';
import type { AppDeps } from '../app.js';
import { notifications, users } from '../db/schema/index.js';
import { logger } from '../lib/logger.js';
import {
  createOptionalNotification,
  emitNotificationsNew,
} from '../notifications/notifications.service.js';
import { chronicle } from './chronicle.service.js';

export const YEAR_RECAP_JOB = 'chronicle.year';
export const YEAR_RECAP_AT_UTC = '10:20';
/** Від цього дня грудня (за Києвом) і до кінця року — по одному на людину. */
const FROM_DAY = 20;
const BATCH = 100;

type Deps = Pick<AppDeps, 'db' | 'env'> & Partial<Pick<AppDeps, 'realtime'>>;

/** «Ваш рік готовий» — раз на рік людям, у яких за рік є хоч одна сесія. Повтор нічого не дублює. */
export async function runYearRecap(deps: Deps, now = new Date()): Promise<number> {
  const { year, month, day } = toZoned(now, 'Europe/Kyiv');
  if (month !== 12 || day < FROM_DAY) return 0;
  let last = 0;
  let sent = 0;
  for (;;) {
    const ids = (
      await deps.db
        .select({ id: users.id })
        .from(users)
        .where(
          and(sql`${users.id} > ${last}`, eq(users.status, 'active'), eq(users.isBanned, false)),
        )
        .orderBy(users.id)
        .limit(BATCH)
    ).map((u) => u.id);
    if (ids.length === 0) return sent;
    last = ids[ids.length - 1]!;
    const done = new Set(
      (
        await deps.db
          .select({ userId: notifications.userId })
          .from(notifications)
          .where(
            and(
              inArray(notifications.userId, ids),
              eq(notifications.type, 'year.recap'),
              sql`json_extract(${notifications.payload}, '$.year') = ${year}`,
            ),
          )
      ).map((r) => r.userId),
    );
    for (const userId of ids) {
      if (done.has(userId)) continue;
      try {
        if (!(await chronicle(deps, userId, year, now)).recap) continue;
        const n = await deps.db.transaction((tx) =>
          createOptionalNotification(deps, tx, {
            userId,
            type: 'year.recap',
            category: 'achievements',
            params: { year },
            entityType: 'user',
            entityId: userId,
          }),
        );
        if (n) {
          emitNotificationsNew(deps, [n]);
          sent++;
        }
      } catch (err) {
        logger.error({ err }, `year recap: user ${userId} failed`);
      }
    }
  }
}
