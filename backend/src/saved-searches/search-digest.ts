import { and, eq, inArray, notExists, or, sql } from 'drizzle-orm';
import { SEARCH_DIGEST_GAMES_MAX, savedFiltersSchema, toZoned, zonedToUtc } from '@nri/shared';
import type { AppDeps } from '../app.js';
import { isTransientDbError } from '../db/errors.js';
import { notifications, savedSearches, users } from '../db/schema/index.js';
import { searchNewGames } from '../games/games.search.js';
import {
  createOptionalNotification,
  emitNotificationsNew,
  getPrefs,
  type NotificationRow,
} from '../notifications/notifications.service.js';
import { logger } from '../lib/logger.js';

export const SEARCH_DIGEST_JOB = 'search.digest';
export const SEARCH_DIGEST_EVERY_MS = 15 * 60_000;
/** Зведення — з цієї години за поясом людини (не встигли — найближчим прогоном того ж дня). */
export const SEARCH_DIGEST_LOCAL_HOUR = 18;
/** Не більше стількох людей за прогін (решта — наступним). */
export const SEARCH_DIGEST_PER_RUN = 200;
/**
 * Відступ відмітки від «зараз»: гра, чия публікація ще комітиться, не випаде між зведеннями.
 */
export const SEARCH_DIGEST_LAG_MS = 60_000;

/** Давніші ігри — вже не новина (довга перерва, відновлений акаунт). */
export const SEARCH_DIGEST_MAX_AGE_MS = 3 * 86_400_000;

type Row = typeof savedSearches.$inferSelect;

/** Початок локальної доби, якщо година зведення вже настала; інакше `null`. */
function dueDayStart(now: Date, timeZone: string): Date | null {
  try {
    const { year, month, day, hour } = toZoned(now, timeZone);
    if (hour < SEARCH_DIGEST_LOCAL_HOUR) return null;
    return zonedToUtc({ year, month, day, hour: 0, minute: 0 }, timeZone);
  } catch (err) {
    logger.error({ err }, `search digest: bad time zone ${timeZone}`);
    return null;
  }
}

/**
 * Щоденне зведення нових ігор за збереженими фільтрами (`search.digest`, категорія `discovery`):
 * активним незабаненим людям із бодай одним фільтром із `notify`, раз на їхню локальну добу від
 * 18:00. Відмітки фільтрів (`seen_until`) і денна (`digested_at`) зсуваються в транзакції зі
 * сповіщенням, тож повтор, збій чи паралельний прогін не дублює, а гра не повторюється. Вимкнена
 * категорія — відмітки зсуваються без пошуку (увімкнення не засипле старим).
 */
export async function runSearchDigests(
  deps: AppDeps,
  now: Date,
  maxPerRun = SEARCH_DIGEST_PER_RUN,
): Promise<NotificationRow[]> {
  const { db } = deps;
  const started = performance.now();
  const live = and(eq(users.status, 'active'), eq(users.isBanned, false));
  const zones = await db
    .selectDistinct({ timeZone: users.timezone })
    .from(savedSearches)
    .innerJoin(users, eq(users.id, savedSearches.userId))
    .where(and(live, eq(savedSearches.notify, true)));
  const due = zones.flatMap(({ timeZone }) => {
    const dayStart = dueDayStart(now, timeZone);
    return dayStart ? [{ timeZone, dayStart }] : [];
  });
  if (due.length === 0) return [];
  const dayStartOf = sql.join(
    due.map((z) => sql`when ${users.timezone} = ${z.timeZone} then ${asDateTime(z.dayStart)}`),
    sql` `,
  );
  const lastDigest = sql`max(${savedSearches.digestedAt})`;
  const people = await db
    .select({ userId: savedSearches.userId })
    .from(savedSearches)
    .innerJoin(users, eq(users.id, savedSearches.userId))
    .where(
      and(
        live,
        inArray(
          users.timezone,
          due.map((z) => z.timeZone),
        ),
      ),
    )
    .groupBy(savedSearches.userId, users.timezone)
    .having(
      and(
        sql`max(${savedSearches.notify}) = 1`,
        or(sql`${lastDigest} is null`, sql`${lastDigest} < (case ${dayStartOf} end)`),
        // Уже надіслане сьогодні — і тоді, коли фільтр, що його дав, видалено.
        notExists(
          db
            .select({ one: sql`1` })
            .from(notifications)
            .where(
              and(
                eq(notifications.userId, savedSearches.userId),
                eq(notifications.type, 'search.digest'),
                sql`${notifications.createdAt} >= (case ${dayStartOf} end)`,
              ),
            ),
        ),
      ),
    )
    // Хто чекає найдовше — першим.
    .orderBy(lastDigest, savedSearches.userId)
    .limit(maxPerRun);

  const created: NotificationRow[] = [];
  let failure: unknown;
  for (const { userId } of people) {
    try {
      const n = await digestUser(deps, userId, now);
      if (n) created.push(n);
    } catch (err) {
      logger.error({ err }, `search digest: user ${userId} failed`);
      if (isTransientDbError(err)) failure ??= err;
      // Постійна помилка: сьогодні більше не пробуємо (відмітки ігор лишаються — спробуємо завтра).
      else
        await db
          .update(savedSearches)
          .set({ digestedAt: now })
          .where(eq(savedSearches.userId, userId))
          .catch((e: unknown) => logger.error({ err: e }, `search digest: mark ${userId} failed`));
    }
  }
  emitNotificationsNew(deps, created);
  if (people.length > 0) {
    logger.info(
      {
        people: people.length,
        sent: created.length,
        durationMs: Math.round(performance.now() - started),
      },
      'search digest',
    );
  }
  if (failure) throw failure;
  return created;
}

/** Момент як літерал datetime(3): у `case` немає колонки, що задала б перетворення. */
const asDateTime = (d: Date) =>
  sql`cast(${d.toISOString().slice(0, 23).replace('T', ' ')} as datetime(3))`;

const notifying = (rows: Row[]) => rows.filter((r) => r.notify);
/** Стан, за яким шукали: змінився до транзакції — зведення буде наступним прогоном. */
const stateOf = (rows: Row[]) => JSON.stringify(notifying(rows));

async function digestUser(
  deps: AppDeps,
  userId: number,
  now: Date,
): Promise<NotificationRow | null> {
  const { db } = deps;
  const mine = eq(savedSearches.userId, userId);
  const seen = await db.select().from(savedSearches).where(mine).orderBy(savedSearches.id);
  const until = new Date(now.getTime() - SEARCH_DIGEST_LAG_MS);
  const oldest = new Date(now.getTime() - SEARCH_DIGEST_MAX_AGE_MS);
  // Фільтр, якого ця версія не розуміє, не шукається й відмітки не зсуває.
  const valid = notifying(seen).flatMap((r) => {
    const { data } = savedFiltersSchema.safeParse(r.filters);
    return data ? [{ id: r.id, seenUntil: r.seenUntil, filters: data }] : [];
  });
  const found = new Map<number, { id: number; title: string; publishedAt: Date }>();
  if ((await getPrefs(deps, userId)).site.discovery) {
    for (const r of valid) {
      if (r.seenUntil >= until) continue;
      const games = await searchNewGames(
        deps,
        userId,
        r.filters,
        { after: r.seenUntil > oldest ? r.seenUntil : oldest, until },
        SEARCH_DIGEST_GAMES_MAX + 1,
      );
      for (const g of games) found.set(g.id, g);
    }
  }
  const games = [...found.values()].sort(
    (a, b) => b.publishedAt.getTime() - a.publishedAt.getTime() || b.id - a.id,
  );
  return db.transaction(async (tx) => {
    const [u] = await tx
      .select({ status: users.status, isBanned: users.isBanned })
      .from(users)
      .where(eq(users.id, userId))
      .for('share');
    if (u?.status !== 'active' || u.isBanned) return null;
    const rows = await tx
      .select()
      .from(savedSearches)
      .where(mine)
      .orderBy(savedSearches.id)
      .for('update');
    if (stateOf(rows) !== stateOf(seen)) return null;
    await tx
      .update(savedSearches)
      .set({ digestedAt: now })
      .where(and(mine, eq(savedSearches.notify, true)));
    if (valid.length > 0) {
      await tx
        .update(savedSearches)
        .set({ seenUntil: sql`greatest(${savedSearches.seenUntil}, ${asDateTime(until)})` })
        .where(
          inArray(
            savedSearches.id,
            valid.map((r) => r.id),
          ),
        );
    }
    if (games.length === 0) return null;
    return createOptionalNotification(deps, tx, {
      userId,
      type: 'search.digest',
      category: 'discovery',
      params: {
        games: games.slice(0, SEARCH_DIGEST_GAMES_MAX).map(({ id, title }) => ({ id, title })),
        ...(games.length > SEARCH_DIGEST_GAMES_MAX ? { more: true } : {}),
      },
      entityType: null,
      entityId: null,
    });
  });
}
