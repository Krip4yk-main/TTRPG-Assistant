import { and, asc, count, eq, inArray, isNull, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/mysql-core';
import { LIMITED_ACHIEVEMENTS } from '@nri/shared';
import type { AppDeps } from '../app.js';
import type { Db } from '../db/client.js';
import { userAchievements, users } from '../db/schema/index.js';
import { logger } from '../lib/logger.js';
import {
  createOptionalNotification,
  emitNotificationsNew,
  type NotificationRow,
} from '../notifications/notifications.service.js';

type Deps = Pick<AppDeps, 'db' | 'env'> & Partial<Pick<AppDeps, 'realtime'>>;

/** Один роздавач місць на всю базу: два проходи разом не роздадуть зайвого. */
const LOCK = 'nri:achievements:limited';
const LOCK_WAIT_SEC = 10;

/** Ключ обмеженої ачівки → скільки місць зайнято (відкликані місця не займають). */
export async function limitedTaken(db: Db): Promise<Map<string, number>> {
  const keys = LIMITED_ACHIEVEMENTS.map((a) => a.key);
  const rows = await db
    .select({ key: userAchievements.key, n: count() })
    .from(userAchievements)
    .where(and(inArray(userAchievements.key, keys), isNull(userAchievements.revokedAt)))
    .groupBy(userAchievements.key);
  return new Map(rows.map((r) => [r.key, r.n]));
}

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/** Ключі, здобуття яких може відкрити обмежену ачівку. */
export const LIMITED_AFTER: ReadonlySet<string> = new Set(
  LIMITED_ACHIEVEMENTS.map((a) => a.limited!.after),
);

/**
 * Роздає вільні місця обмежених ачівок (перші майстри й гравці сайту) у транзакції `tx`: тим, хто
 * раніше за інших здобув `after`, ще не має цієї ачівки (і не мав відкликаної), живий і не
 * забанений. Здобуто — в ту саму мить, що й `after`. `only` — дати лише цій людині, якщо її черга
 * вже настала (решту роздасть загальний прохід). Порожньо, якщо роздавач зайнятий.
 */
export async function claimLimited(
  tx: Tx,
  now: Date,
  only?: number,
): Promise<Map<number, string[]>> {
  const added = new Map<number, string[]>();
  const [[lock]] = (await tx.execute(
    sql`SELECT GET_LOCK(${LOCK}, ${LOCK_WAIT_SEC}) AS got`,
  )) as unknown as [[{ got: number | null }]];
  if (Number(lock?.got) !== 1) {
    logger.warn('achievements: limited places are busy, skipped');
    return added;
  }
  try {
    for (const def of LIMITED_ACHIEVEMENTS) {
      const { after, places } = def.limited!;
      const [taken] = await tx
        .select({ n: count() })
        .from(userAchievements)
        .where(and(eq(userAchievements.key, def.key), isNull(userAchievements.revokedAt)));
      const left = places - (taken?.n ?? 0);
      if (left <= 0) continue;
      const own = alias(userAchievements, 'own');
      const queue = await tx
        .select({ userId: userAchievements.userId, earnedAt: userAchievements.earnedAt })
        .from(userAchievements)
        .innerJoin(users, eq(users.id, userAchievements.userId))
        .leftJoin(own, and(eq(own.userId, userAchievements.userId), eq(own.key, def.key)))
        .where(
          and(
            eq(userAchievements.key, after),
            isNull(userAchievements.revokedAt),
            eq(users.status, 'active'),
            eq(users.isBanned, false),
            isNull(own.userId),
          ),
        )
        .orderBy(asc(userAchievements.earnedAt), asc(userAchievements.userId))
        .limit(left);
      for (const p of queue) {
        if (only !== undefined && p.userId !== only) continue;
        const [r] = await tx
          .insert(userAchievements)
          .ignore()
          .values({ userId: p.userId, key: def.key, earnedAt: p.earnedAt, createdAt: now });
        if (r.affectedRows > 0) added.set(p.userId, [...(added.get(p.userId) ?? []), def.key]);
      }
    }
  } finally {
    await tx.execute(sql`SELECT RELEASE_LOCK(${LOCK})`);
  }
  return added;
}

/**
 * Загальний прохід вільних місць (після звичайного підрахунку): кому дісталося — сповіщення.
 * Повертає, кому що додано.
 */
export async function awardLimited(deps: Deps, now: Date): Promise<Map<number, string[]>> {
  const created: NotificationRow[] = [];
  let added = new Map<number, string[]>();
  try {
    await deps.db.transaction(async (tx) => {
      added = await claimLimited(tx, now);
      for (const [userId, keys] of added) {
        const n = await createOptionalNotification(deps, tx, {
          userId,
          type: 'achievement.earned',
          category: 'achievements',
          params: { achievements: keys },
          entityType: 'user',
          entityId: userId,
        });
        if (n) created.push(n);
      }
    });
  } catch (err) {
    logger.error({ err }, 'achievements: limited places failed');
    return new Map();
  }
  emitNotificationsNew(deps, created);
  return added;
}
