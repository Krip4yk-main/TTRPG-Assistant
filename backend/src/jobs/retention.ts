import { and, asc, eq, isNotNull, isNull, lt, lte, ne, or, type SQL } from 'drizzle-orm';
import type { MySqlTable } from 'drizzle-orm/mysql-core';
import {
  DEACTIVATED_KEEP_DAYS,
  MODERATION_KEEP_DAYS,
  REPORT_KEEP_DAYS,
  TOMBSTONE_KEEP_DAYS,
  UNREAD_NOTIFICATION_KEEP_DAYS,
} from '@nri/shared';
import type { AppDeps } from '../app.js';
import { isTransientDbError } from '../db/errors.js';
import {
  complaints,
  events,
  identityTombstones,
  moderationDigestLog,
  moderationLog,
  notifications,
  sanctions,
  testerReports,
  textAlerts,
  users,
} from '../db/schema/index.js';
import { AppError } from '../http/errors.js';
import { logger } from '../lib/logger.js';
import { eraseDeletedAccount } from '../users/users.service.js';

type Deps = Pick<AppDeps, 'db'>;
const BATCH = 1000;
const DAY_MS = 86_400_000;
/** Стертих за прогін щонайбільше: незворотна дія йде малими пачками. */
export const ERASE_PER_RUN = 50;

const before = (now: Date, days: number): Date => new Date(now.getTime() - days * DAY_MS);

/** Пачками, доки є що видаляти (короткі блокування). */
async function purge({ db }: Deps, table: MySqlTable, where: SQL | undefined): Promise<number> {
  // Порожня умова видалила б усе.
  if (!where) throw new Error('retention: empty condition');
  let total = 0;
  for (;;) {
    const [res] = await db.delete(table).where(where).limit(BATCH);
    total += res.affectedRows;
    if (res.affectedRows < BATCH) return total;
  }
}

/** Розглянуті скарги, завершені обмеження (з апеляціями), журнали й закриті тривоги про тексти. */
export async function purgeModeration(deps: Deps, now = new Date()): Promise<number> {
  const cut = before(now, MODERATION_KEEP_DAYS);
  let total = 0;
  total += await purge(
    deps,
    complaints,
    and(ne(complaints.status, 'new'), lt(complaints.resolvedAt, cut)),
  );
  total += await purge(
    deps,
    sanctions,
    or(
      lt(sanctions.liftedAt, cut),
      lt(sanctions.endsAt, cut),
      // Попередження кінця не має: рахуємо від накладення.
      and(eq(sanctions.type, 'warning'), lt(sanctions.startsAt, cut)),
    ),
  );
  total += await purge(deps, moderationLog, lt(moderationLog.createdAt, cut));
  total += await purge(deps, moderationDigestLog, lt(moderationDigestLog.createdAt, cut));
  total += await purge(
    deps,
    events,
    and(lt(events.createdAt, cut), isNotNull(events.dispatchedAt)),
  );
  total += await purge(
    deps,
    textAlerts,
    or(lt(textAlerts.adminAt, cut), lt(textAlerts.supersededAt, cut)),
  );
  return total;
}

/** Відбитки способів входу без чинного блокування. */
export async function purgeTombstones(deps: Deps, now = new Date()): Promise<number> {
  return purge(
    deps,
    identityTombstones,
    and(
      eq(identityTombstones.isBanned, false),
      lt(identityTombstones.createdAt, before(now, TOMBSTONE_KEEP_DAYS)),
    ),
  );
}

export async function purgeUnreadNotifications(deps: Deps, now = new Date()): Promise<number> {
  return purge(
    deps,
    notifications,
    and(
      isNull(notifications.readAt),
      lt(notifications.createdAt, before(now, UNREAD_NOTIFICATION_KEEP_DAYS)),
    ),
  );
}

export async function purgeReports(deps: Deps, now = new Date()): Promise<number> {
  return purge(deps, testerReports, lt(testerReports.createdAt, before(now, REPORT_KEEP_DAYS)));
}

/**
 * Стирає акаунти, деактивовані понад `DEACTIVATED_KEEP_DAYS` тому. Заблокований чекає кінця
 * блокування (постійний стирає `ban-wipe`). Відновлення чи нова деактивація тим часом — не стирає:
 * рядок звіряється під блокуванням за часом видалення.
 */
export async function eraseDeactivated(
  deps: AppDeps,
  now = new Date(),
  maxPerRun = ERASE_PER_RUN,
): Promise<number> {
  const due = await deps.db
    .select({ id: users.id, deletedAt: users.deletedAt })
    .from(users)
    .where(
      and(
        eq(users.status, 'deleted'),
        eq(users.isBanned, false),
        or(isNotNull(users.birthDate), isNotNull(users.deletedNickname)),
        lte(users.deletedAt, before(now, DEACTIVATED_KEEP_DAYS)),
      ),
    )
    .orderBy(asc(users.id))
    .limit(maxPerRun);
  let erased = 0;
  let failure: unknown;
  for (const { id, deletedAt } of due) {
    try {
      await eraseDeletedAccount(deps, {
        userId: id,
        deletedAt: deletedAt!.getTime(),
        consume: () => Promise.resolve(true),
      });
      erased++;
    } catch (err) {
      // Відновлено чи стерто, доки чекали, — не помилка.
      if (err instanceof AppError) continue;
      logger.error({ err }, `retention: erase of user ${id} failed`);
      if (isTransientDbError(err)) failure ??= err;
    }
  }
  if (erased) logger.info({ erased }, 'retention: deactivated accounts erased');
  if (failure) throw failure;
  return erased;
}
