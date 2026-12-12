import { and, asc, eq, gt, inArray } from 'drizzle-orm';
import type { AppDeps } from '../app.js';
import { userAchievements, users } from '../db/schema/index.js';
import { logger } from '../lib/logger.js';
import {
  createOptionalNotification,
  emitNotificationsNew,
  type NotificationRow,
} from '../notifications/notifications.service.js';
import { loadFacts, touchedUsers } from './facts.js';
import { awardLimited, claimLimited, LIMITED_AFTER } from './pioneers.js';
import { evaluate } from './rules.js';

export const ACHIEVEMENTS_JOB = 'achievements.recent';
export const ACHIEVEMENTS_EVERY_MS = 10 * 60_000;
/** Перекриття вікон: пропущений запуск чи пізній коміт не губить людей. */
const OVERLAP_MS = 60 * 60_000;
export const ACHIEVEMENTS_DAILY_JOB = 'achievements.daily';
/** Щоденний повний прохід (роки, пропущене); до ранкових задач. */
export const ACHIEVEMENTS_DAILY_AT_UTC = '02:40';
const BATCH = 100;

type Deps = Pick<AppDeps, 'db' | 'env'> & Partial<Pick<AppDeps, 'realtime'>>;

/**
 * Записує здобуте людьми `userIds` й сповіщає (одне сповіщення на людину за прохід). Повтор і
 * паралельний прогін нічого не дублюють: рядок — `INSERT IGNORE`, сповіщення — лише тому, хто
 * вставив. Забаненим, видаленим і неактивним — нічого. Повертає, кому що додано.
 */
export async function awardUsers(
  deps: Deps,
  userIds: readonly number[],
  now: Date,
): Promise<Map<number, string[]>> {
  const added = new Map<number, string[]>();
  const created: NotificationRow[] = [];
  for (let i = 0; i < userIds.length; i += BATCH) {
    const chunk = userIds.slice(i, i + BATCH);
    const live = (
      await deps.db
        .select({ id: users.id })
        .from(users)
        .where(and(inArray(users.id, chunk), eq(users.status, 'active'), eq(users.isBanned, false)))
    ).map((u) => u.id);
    if (live.length === 0) continue;
    const [{ facts, qualified }, existing] = await Promise.all([
      loadFacts(deps.db, live, now),
      deps.db
        .select({ userId: userAchievements.userId, key: userAchievements.key })
        .from(userAchievements)
        .where(inArray(userAchievements.userId, live)),
    ]);
    const known = new Set(existing.map((e) => e.userId));
    const have = new Set(existing.map((e) => `${e.userId}:${e.key}`));
    for (const [userId, f] of facts) {
      try {
        const fresh = [...evaluate(f, now, qualified).earned]
          .filter(([key]) => !have.has(`${userId}:${key}`))
          .sort((a, b) => a[1].getTime() - b[1].getTime());
        if (fresh.length === 0) continue;
        const keys: string[] = [];
        await deps.db.transaction(async (tx) => {
          // Людину могли стерти чи заблокувати, доки збиралися факти.
          const [u] = await tx
            .select({ status: users.status, isBanned: users.isBanned })
            .from(users)
            .where(eq(users.id, userId))
            .for('share');
          if (u?.status !== 'active' || u.isBanned) return;
          for (const [key, earnedAt] of fresh) {
            const [r] = await tx
              .insert(userAchievements)
              .ignore()
              .values({ userId, key, earnedAt, createdAt: now });
            if (r.affectedRows > 0) keys.push(key);
          }
          if (keys.length === 0) return;
          // Перша сесія може відкрити місце серед перших на сайті — одним сповіщенням із нею.
          if (keys.some((k) => LIMITED_AFTER.has(k))) {
            keys.push(...((await claimLimited(tx, now, userId)).get(userId) ?? []));
          }
          const n = await createOptionalNotification(deps, tx, {
            userId,
            type: 'achievement.earned',
            category: 'achievements',
            params: {
              achievements: keys,
              ...(known.has(userId) ? {} : { firstAchievements: true as const }),
            },
            entityType: 'user',
            entityId: userId,
          });
          if (n) created.push(n);
        });
        if (keys.length) added.set(userId, keys);
      } catch (err) {
        logger.error({ err }, `achievements: user ${userId} failed`);
      }
    }
  }
  emitNotificationsNew(deps, created);
  return added;
}

/**
 * Одразу після дії людини (календар, голос, кубики): збій дію не валить — пропущене додасть
 * щоденний прохід.
 */
export async function awardNow(deps: Deps, userId: number, what: string): Promise<void> {
  await awardUsers(deps, [userId], new Date()).catch((err: unknown) =>
    logger.error({ err }, `achievements after ${what} failed`),
  );
}

/** Люди, зачеплені недавніми змінами (сесії, завершення ігор, опрацьовані відгуки). */
export async function runRecentAchievements(deps: Deps, slot: Date, now = new Date()) {
  const since = new Date(slot.getTime() - ACHIEVEMENTS_EVERY_MS - OVERLAP_MS);
  const added = await awardUsers(deps, await touchedUsers(deps.db, since), now);
  // Перші місця — після звичайних: щойно здобута перша сесія вже в базі.
  for (const [id, keys] of await awardLimited(deps, now)) {
    added.set(id, [...(added.get(id) ?? []), ...keys]);
  }
  return added;
}

/** Повний прохід усіх активних людей. */
export async function runDailyAchievements(deps: Deps, now = new Date()): Promise<number> {
  let last = 0;
  let total = 0;
  for (;;) {
    const ids = (
      await deps.db
        .select({ id: users.id })
        .from(users)
        .where(and(gt(users.id, last), eq(users.status, 'active'), eq(users.isBanned, false)))
        .orderBy(asc(users.id))
        .limit(BATCH)
    ).map((u) => u.id);
    if (ids.length === 0) return total + (await awardLimited(deps, now)).size;
    last = ids[ids.length - 1]!;
    total += (await awardUsers(deps, ids, now)).size;
  }
}
