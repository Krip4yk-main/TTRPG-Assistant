import { and, eq, isNull } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import type { Tx } from '../applications/applications.rules.js';
import { gameMembers, games } from '../db/schema/index.js';
import { isHiddenFromNonGm } from '../games/games.visibility.js';
import { AppError } from '../http/errors.js';

type GameRow = typeof games.$inferSelect;

/**
 * Співмайстер (План 70): активний учасник із роллю `co_gm` — один на гру. Права — лише розклад:
 * перенести чи скасувати сесію, уточнити час, «Інший час», спільний час і голосування за час.
 */
export async function isCoGm(db: Db | Tx, gameId: number, userId: number): Promise<boolean> {
  const [m] = await db
    .select({ id: gameMembers.id })
    .from(gameMembers)
    .where(
      and(
        eq(gameMembers.gameId, gameId),
        eq(gameMembers.userId, userId),
        eq(gameMembers.role, 'co_gm'),
        isNull(gameMembers.leftAt),
      ),
    );
  return Boolean(m);
}

/** Майстер або співмайстер керує розкладом гри. */
export async function canSchedule(db: Db | Tx, game: GameRow, userId: number): Promise<boolean> {
  return game.gmUserId === userId || isCoGm(db, game.id, userId);
}

/** Як перевірка майстра: прихована від не-майстра гра — 404, інакше без права — 403 `FORBIDDEN`. */
export async function assertCanSchedule(db: Db | Tx, game: GameRow, userId: number): Promise<void> {
  if (await canSchedule(db, game, userId)) return;
  if (isHiddenFromNonGm(game)) throw new AppError(404, 'NOT_FOUND');
  throw new AppError(403, 'FORBIDDEN');
}
