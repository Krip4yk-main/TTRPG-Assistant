import { and, eq, exists, gt, inArray, isNull, lte, notExists, or, sql } from 'drizzle-orm';
import { NO_NEXT_SESSION_AFTER_MS, NO_NEXT_SESSION_REPEAT_MS, SERIES_KINDS } from '@nri/shared';
import type { AppDeps } from '../app.js';
import { isTransientDbError } from '../db/errors.js';
import { gameSessions, games, users } from '../db/schema/index.js';
import {
  createOptionalNotification,
  emitNotificationsNew,
  type NotificationRow,
} from '../notifications/notifications.service.js';
import { keepUpdatedAt } from './dead-games/rules.js';
import { logger } from '../lib/logger.js';

export const NEXT_SESSION_NUDGE_JOB = 'games.next_session_nudge';
/** Щогодини: «через 12 год після початку останньої сесії» — з точністю до години. */
export const NEXT_SESSION_NUDGE_EVERY_MS = 3_600_000;

type Deps = Pick<AppDeps, 'db' | 'env'> & Partial<Pick<AppDeps, 'realtime'>>;

/**
 * Умова нагадування на момент `now` (і для вибірки, і для атомарного оновлення): модуль чи
 * кампанія набирає чи йде; жодної запланованої сесії в майбутньому; остання сесія (запланована
 * чи проведена) почалась щонайменше 12 год тому — і хоч одна сесія була; нагадування ще не було
 * або було щонайменше 7 днів тому. Скасовані сесії не рахуються: «все скасували» — теж привід.
 */
function due(now: Date) {
  const since = new Date(now.getTime() - NO_NEXT_SESSION_AFTER_MS);
  const live = and(
    eq(gameSessions.gameId, games.id),
    inArray(gameSessions.status, ['scheduled', 'done']),
    // Додане вручну зі старої історії (План 81) про розклад нічого не каже.
    eq(gameSessions.historyOnly, false),
  );
  return and(
    inArray(games.kind, [...SERIES_KINDS]),
    inArray(games.status, ['recruiting', 'started']),
    or(
      isNull(games.noNextRemindedAt),
      lte(games.noNextRemindedAt, new Date(now.getTime() - NO_NEXT_SESSION_REPEAT_MS)),
    ),
    exists(
      sql`(select 1 from ${gameSessions} where ${live} and ${lte(gameSessions.startsAt, since)})`,
    ),
    notExists(
      sql`(select 1 from ${gameSessions} where ${live} and ${gt(gameSessions.startsAt, since)})`,
    ),
  );
}

/**
 * «Наступної сесії ще немає» (`game.no_next_session`, категорія `schedule` — вимикається):
 * майстру модуля чи кампанії, коли минула остання сесія, а наступної немає (правила повторення
 * немає або всі майбутні скасовано). Посилання — сторінка гри: там «Підібрати час» і «Змінити
 * розклад». Позначка `games.no_next_reminded_at` ставиться в транзакції разом зі сповіщенням,
 * тож повтор задачі чи паралельний прогін не дублюють; неактивному чи забаненому майстру —
 * лише позначка. Повертає id ігор, про які нагадано.
 */
export async function runNextSessionNudges(deps: Deps, now: Date): Promise<number[]> {
  const rows = await deps.db
    .select({
      id: games.id,
      title: games.title,
      gmUserId: games.gmUserId,
      gmStatus: users.status,
      gmBanned: users.isBanned,
    })
    .from(games)
    .innerJoin(users, eq(users.id, games.gmUserId))
    .where(due(now));
  const reminded: number[] = [];
  const created: NotificationRow[] = [];
  let failure: unknown;
  for (const g of rows) {
    try {
      const n = await deps.db.transaction(async (tx) => {
        const [res] = await tx
          .update(games)
          .set({ noNextRemindedAt: now, ...keepUpdatedAt })
          .where(and(eq(games.id, g.id), due(now)));
        if (res.affectedRows === 0) return undefined;
        if (g.gmStatus !== 'active' || g.gmBanned) return null;
        return createOptionalNotification(deps, tx, {
          userId: g.gmUserId,
          type: 'game.no_next_session',
          category: 'schedule',
          params: { gameId: g.id, gameTitle: g.title },
          entityType: 'game',
          entityId: g.id,
        });
      });
      if (n === undefined) continue;
      reminded.push(g.id);
      if (n) created.push(n);
    } catch (err) {
      logger.error({ err }, `next session nudge: game ${g.id} failed`);
      if (isTransientDbError(err)) failure ??= err;
    }
  }
  emitNotificationsNew(deps, created);
  if (failure) throw failure;
  return reminded;
}
