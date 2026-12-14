import { and, eq, gte, isNull, ne, or } from 'drizzle-orm';
import { NOT_HELD_REASON, type SessionDto } from '@nri/shared';
import type { AppDeps } from '../app.js';
import { retryDeadlock } from '../db/errors.js';
import {
  gameApplications,
  games,
  gameSessions,
  notes,
  ratings,
  sessionAttendance,
} from '../db/schema/index.js';
import { logEvent } from '../events/events.service.js';
import { AppError } from '../http/errors.js';
import { republish } from '../ratings/ratings.service.js';
import { sessionsChanged } from '../realtime/game-rooms.js';
import { syncChannelPost } from '../telegram-channel/channel.service.js';
import { markOwnChange } from '../views/views.service.js';
import { loadForGm, reload } from './sessions.service.js';

/**
 * «Не відбулася» (Плани 80–81): майстер виправляє сесію, відмічену проведеною, — без строку, лише він.
 * Щойно хтось із гравців її оцінив — 409 `SESSION_RATED`: гра була, і погану оцінку так не стерти.
 * Сесія стає скасованою (`not_held`), присутність і оцінки за неї зникають. Завершений ваншот знову
 * набирає (і заявки, які закрило завершення): його скасовану сесію можна перенести на інший день (як
 * звичайну скасовану сесію ваншота). Учасники дізнаються зі звичайного сповіщення про скасування.
 * Додана вручну минула сесія (`history_only`) просто видаляється — `null`.
 */
export async function markNotHeld(
  deps: AppDeps,
  userId: number,
  sessionId: number,
): Promise<SessionDto | null> {
  const g = await loadForGm(deps, userId, sessionId);
  const outcome = await retryDeadlock(() =>
    deps.db.transaction(async (tx) => {
      const [game] = await tx.select().from(games).where(eq(games.id, g.id)).for('update');
      if (!game) throw new AppError(404, 'NOT_FOUND');
      const [session] = await tx
        .select()
        .from(gameSessions)
        .where(eq(gameSessions.id, sessionId))
        .for('update');
      if (!session) throw new AppError(404, 'NOT_FOUND');
      if (session.status !== 'done') throw new AppError(409, 'SESSION_INVALID_STATE');
      // Додану вручну минулу сесію просто прибираємо: її й не було в розкладі. Та чужі нотатки до
      // неї не зникають (видалення сесії стерло б і їх) — тоді вона лишається скасованою, без сповіщень.
      if (session.historyOnly) {
        const [foreign] = await tx
          .select({ id: notes.id })
          .from(notes)
          .where(and(eq(notes.sessionId, sessionId), ne(notes.userId, userId)))
          .limit(1)
          .for('update');
        if (!foreign) {
          await tx.delete(gameSessions).where(eq(gameSessions.id, sessionId));
          return 'removed' as const;
        }
        await tx
          .update(gameSessions)
          .set({ status: 'cancelled', cancelReason: NOT_HELD_REASON, doneAt: null })
          .where(eq(gameSessions.id, sessionId));
        await tx.delete(sessionAttendance).where(eq(sessionAttendance.sessionId, sessionId));
        return 'hidden' as const;
      }
      const isOneshot = game.kind === 'oneshot';
      // Скасовану чи закриту адміністрацією гру це не відкриває.
      if (game.status === 'cancelled' || game.closedByAdmin) {
        throw new AppError(409, 'GAME_INVALID_TRANSITION');
      }
      // Оцінки за цю сесію; у ваншота вони підсумкові (без сесії).
      const slot = and(
        eq(ratings.gameId, game.id),
        isOneshot
          ? or(isNull(ratings.sessionId), eq(ratings.sessionId, sessionId))
          : eq(ratings.sessionId, sessionId),
      );
      const [byPlayer] = await tx
        .select({ id: ratings.id })
        .from(ratings)
        .where(and(slot, eq(ratings.declined, false), ne(ratings.raterId, game.gmUserId)))
        .limit(1);
      if (byPlayer) throw new AppError(409, 'SESSION_RATED');
      await tx
        .update(gameSessions)
        .set({ status: 'cancelled', cancelReason: NOT_HELD_REASON, doneAt: null, autoDone: false })
        .where(eq(gameSessions.id, sessionId));
      await tx.delete(sessionAttendance).where(eq(sessionAttendance.sessionId, sessionId));
      if (isOneshot && game.status === 'finished') {
        await tx
          .update(games)
          .set({ status: 'recruiting', startedAt: null, finishedAt: null })
          .where(eq(games.id, game.id));
        // Заявки, які закрило це завершення, знову чекають рішення майстра.
        if (game.finishedAt) {
          await tx
            .update(gameApplications)
            .set({ status: 'pending', cancelReason: null, decidedAt: null })
            .where(
              and(
                eq(gameApplications.gameId, game.id),
                eq(gameApplications.status, 'cancelled'),
                eq(gameApplications.cancelReason, 'game_finished'),
                gte(gameApplications.decidedAt, new Date(game.finishedAt.getTime() - 60_000)),
              ),
            );
        }
      }
      // Лишились хіба оцінки самого майстра й відмови гравців.
      const rated = await tx
        .selectDistinct({ userId: ratings.rateeId, role: ratings.role })
        .from(ratings)
        .where(slot)
        .orderBy(ratings.rateeId, ratings.role);
      if (rated.length) {
        await tx.delete(ratings).where(slot);
        for (const r of rated) await republish(tx, r.userId, r.role);
      }
      return isOneshot ? ('oneshot' as const) : ('series' as const);
    }),
  );
  if (outcome === 'removed') {
    sessionsChanged(deps, g.id);
    return null;
  }
  if (outcome === 'hidden') {
    await markOwnChange(deps, userId, 'session', [sessionId]);
    sessionsChanged(deps, g.id);
    return reload(deps, userId, sessionId);
  }
  const oneshot = outcome === 'oneshot';
  await logEvent(deps.db, {
    type: 'session.cancelled',
    userId,
    entityType: 'session',
    entityId: sessionId,
    payload: { gameId: g.id, reason: NOT_HELD_REASON },
  });
  if (oneshot) await markOwnChange(deps, userId, 'game', [g.id]);
  await markOwnChange(deps, userId, 'session', [sessionId]);
  sessionsChanged(deps, g.id);
  if (oneshot) await syncChannelPost(deps, g.id);
  return reload(deps, userId, sessionId);
}
