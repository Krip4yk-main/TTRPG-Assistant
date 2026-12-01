import { and, eq, isNull, lt, or, sql } from 'drizzle-orm';
import { toZoned } from '@nri/shared';
import { sessionsOfUser } from '../achievements/facts.js';
import type { AppDeps } from '../app.js';
import { gameMembers, games, gameSessions, users } from '../db/schema/index.js';
import { logger } from '../lib/logger.js';
import {
  createOptionalNotification,
  emitNotificationsNew,
} from '../notifications/notifications.service.js';

export const YEAR_RECAP_JOB = 'chronicle.year';
export const YEAR_RECAP_EVERY_MS = 3_600_000;
/** Від цього дня грудня (за Києвом) і до кінця року — по одному на людину. */
const FROM_DAY = 20;
/** Людей за один запуск: джоб не має тримати воркер довго, решта — за годину. */
const BATCH = 200;
const DAY = 86_400_000;

type Deps = Pick<AppDeps, 'db' | 'env'> & Partial<Pick<AppDeps, 'realtime'>>;

/**
 * «Ваш рік готовий» — раз на рік людям, у яких за рік є хоч одна сесія. Позначка (`recap_year`)
 * ставиться разом зі сповіщенням умовним оновленням: видалене сповіщення чи паралельний запуск
 * другого не дасть. Хто вимкнув категорію — лише позначка.
 */
export async function runYearRecap(deps: Deps, now = new Date()): Promise<number> {
  const { year, month, day } = toZoned(now, 'Europe/Kyiv');
  if (month !== 12 || day < FROM_DAY) return 0;
  // Запас у добу на пояси; точний рік — у поясі людини.
  const from = new Date(Date.UTC(year, 0, 1) - DAY);
  const done = and(eq(gameSessions.status, 'done'), sql`${gameSessions.startsAt} >= ${from}`);
  const people = await deps.db
    .select({ id: users.id, timezone: users.timezone })
    .from(users)
    .where(
      and(
        eq(users.status, 'active'),
        eq(users.isBanned, false),
        or(isNull(users.recapYear), lt(users.recapYear, year)),
        sql`(exists (select 1 from ${gameSessions} join ${games} on ${games.id} = ${gameSessions.gameId} where ${done} and ${games.gmUserId} = ${users.id}) or exists (select 1 from ${gameSessions} join ${gameMembers} on ${gameMembers.gameId} = ${gameSessions.gameId} where ${done} and ${gameMembers.userId} = ${users.id}))`,
      ),
    )
    // Щогодини інший порядок: ті, хто ще не грав, не займають усю пачку.
    .orderBy(sql`crc32(concat(${users.id}, ':', ${now.getTime()}))`)
    .limit(BATCH);
  let sent = 0;
  for (const { id: userId, timezone } of people) {
    try {
      const played = (await sessionsOfUser(deps.db, userId, now)).some(
        (s) => toZoned(s.startsAt, timezone).year === year,
      );
      // Ще не грав (лише склад гри): сесію можуть відмітити до кінця року.
      if (!played) continue;
      const note = await deps.db.transaction(async (tx) => {
        const [res] = await tx
          .update(users)
          .set({ recapYear: year })
          .where(and(eq(users.id, userId), or(isNull(users.recapYear), lt(users.recapYear, year))));
        if (res.affectedRows === 0) return null;
        return createOptionalNotification(deps, tx, {
          userId,
          type: 'year.recap',
          category: 'achievements',
          params: { year },
          entityType: 'user',
          entityId: userId,
        });
      });
      if (note) {
        emitNotificationsNew(deps, [note]);
        sent++;
      }
    } catch (err) {
      logger.error({ err }, `year recap: user ${userId} failed`);
    }
  }
  return sent;
}
