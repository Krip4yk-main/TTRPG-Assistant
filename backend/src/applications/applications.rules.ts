import { and, count, eq, inArray, isNull } from 'drizzle-orm';
import {
  BLOCKLIST_MAX,
  meetsAgeRating,
  type AgeRating,
  type ApplicationCancelReason,
} from '@nri/shared';
import type { Db } from '../db/client.js';
import { gameApplications, gameMembers, gmBlacklist, users } from '../db/schema/index.js';
import { logEvent } from '../events/events.service.js';
import { AppError } from '../http/errors.js';
import { viewerAge } from '../games/games.visibility.js';

/** Транзакція drizzle (той самий API, що й `Db`). */
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/** Скасована `pending`-заявка: для подій після коміту. */
export interface CancelledApplication {
  id: number;
  gameId: number;
  userId: number;
}

const RATING_RANK: Record<AgeRating, number> = { none: 0, '16+': 1, '18+': 2, '21+': 3 };

export const isRatingRaised = (from: AgeRating, to: AgeRating): boolean =>
  RATING_RANK[to] > RATING_RANK[from];

async function cancelPending(
  tx: Tx,
  rows: CancelledApplication[],
  reason: ApplicationCancelReason,
  now: Date,
): Promise<CancelledApplication[]> {
  if (rows.length === 0) return [];
  await tx
    .update(gameApplications)
    .set({ status: 'cancelled', cancelReason: reason, decidedAt: now })
    .where(
      and(
        inArray(
          gameApplications.id,
          rows.map((r) => r.id),
        ),
        eq(gameApplications.status, 'pending'),
      ),
    );
  return rows;
}

/**
 * Порядок блокувань у всіх транзакціях заявок/учасників: рядок гри → рядок користувача
 * (заявника) → заявки/членства. `deleteAccount` іде тим самим порядком (спершу свої ігри,
 * потім себе), тож затвердження й видалення акаунта не блокують одне одного по колу.
 *
 * Користувач під спільним блокуванням: видалення акаунта (X на `users`) чекає на
 * заявку/затвердження й навпаки. Неіснуючий — `null`.
 */
export async function lockUser(
  tx: Tx,
  userId: number,
  mode: 'share' | 'update' = 'share',
): Promise<typeof users.$inferSelect | null> {
  const [u] = await tx.select().from(users).where(eq(users.id, userId)).for(mode);
  return u ?? null;
}

/**
 * Додає до списку блокувань; `false` — запис уже був. Повний список — 409 `BLOCKLIST_FULL`
 * (одночасні додавання можуть перейти межу на одиниці — межа лише від зловживань).
 */
export async function insertBlock(tx: Tx, gmUserId: number, userId: number): Promise<boolean> {
  const [ins] = await tx.insert(gmBlacklist).ignore().values({ gmUserId, userId });
  if (ins.affectedRows === 0) return false;
  const [c] = await tx
    .select({ n: count() })
    .from(gmBlacklist)
    .where(eq(gmBlacklist.gmUserId, gmUserId));
  if ((c?.n ?? 0) > BLOCKLIST_MAX) throw new AppError(409, 'BLOCKLIST_FULL');
  return true;
}

/** Скасовує `pending`-заявку користувача на гру (бан у грі). Викликати в транзакції. */
export async function cancelPendingOfUser(
  tx: Tx,
  gameId: number,
  userId: number,
  reason: ApplicationCancelReason,
  now: Date = new Date(),
): Promise<CancelledApplication[]> {
  const rows = await tx
    .select({
      id: gameApplications.id,
      gameId: gameApplications.gameId,
      userId: gameApplications.userId,
    })
    .from(gameApplications)
    .where(
      and(
        eq(gameApplications.gameId, gameId),
        eq(gameApplications.userId, userId),
        eq(gameApplications.status, 'pending'),
      ),
    )
    .for('update');
  return cancelPending(tx, rows, reason, now);
}

/**
 * Скасовує всі `pending`-заявки на ці ігри (`game_cancelled` / `game_finished`).
 * Викликати в транзакції.
 */
export async function cancelPendingForGames(
  tx: Tx,
  gameIds: number[],
  now: Date = new Date(),
  reason: 'game_cancelled' | 'game_finished' = 'game_cancelled',
): Promise<CancelledApplication[]> {
  if (gameIds.length === 0) return [];
  const rows = await tx
    .select({
      id: gameApplications.id,
      gameId: gameApplications.gameId,
      userId: gameApplications.userId,
    })
    .from(gameApplications)
    .where(and(inArray(gameApplications.gameId, gameIds), eq(gameApplications.status, 'pending')))
    .for('update');
  return cancelPending(tx, rows, reason, now);
}

/**
 * Підняття вікової позначки гри (викликати в транзакції, яка вже змінила рядок `games`,
 * тобто тримає на ньому X-блокування — заявки й затвердження беруть на гру `FOR SHARE`):
 * активний учасник, молодший за нову позначку → 409 `AGE_RATING_HAS_MINORS`; інакше
 * `pending`-заявки молодших скасовуються з причиною `age_rating`.
 */
export async function applyAgeRatingRaise(
  tx: Tx,
  gameId: number,
  rating: AgeRating,
  now: Date = new Date(),
): Promise<CancelledApplication[]> {
  const fails = (u: { userId: number; birthDate: string | null; timezone: string }) =>
    !meetsAgeRating(viewerAge(u, now), rating);
  const members = await tx
    .select({ userId: users.id, birthDate: users.birthDate, timezone: users.timezone })
    .from(gameMembers)
    .innerJoin(users, eq(users.id, gameMembers.userId))
    .where(and(eq(gameMembers.gameId, gameId), isNull(gameMembers.leftAt)));
  if (members.some(fails)) throw new AppError(409, 'AGE_RATING_HAS_MINORS');
  const pending = await tx
    .select({
      id: gameApplications.id,
      gameId: gameApplications.gameId,
      userId: gameApplications.userId,
      birthDate: users.birthDate,
      timezone: users.timezone,
    })
    .from(gameApplications)
    .innerJoin(users, eq(users.id, gameApplications.userId))
    .where(and(eq(gameApplications.gameId, gameId), eq(gameApplications.status, 'pending')))
    .for('update');
  const minors = pending
    .filter(fails)
    .map(({ id, gameId: g, userId }) => ({ id, gameId: g, userId }));
  return cancelPending(tx, minors, 'age_rating', now);
}

/** Події автоскасування — по одній на заявку (після коміту). */
export async function logCancelled(
  db: Db,
  rows: CancelledApplication[],
  type: 'application.cancelled_age' | 'application.cancelled_game',
): Promise<void> {
  for (const r of rows) {
    await logEvent(db, {
      type,
      userId: r.userId,
      entityType: 'application',
      entityId: r.id,
      payload: { gameId: r.gameId, applicantId: r.userId },
    });
  }
}
