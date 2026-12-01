import { and, asc, eq, inArray, isNull, notExists, or, sql } from 'drizzle-orm';
import { ageOn, localDate, meetsAgeRating, type PlayAgainDto } from '@nri/shared';
import { sessionsOfUser } from '../achievements/facts.js';
import type { AppDeps } from '../app.js';
import type { Tx } from '../applications/applications.rules.js';
import type { Db } from '../db/client.js';
import { games, gmBlacklist, playAgain, users } from '../db/schema/index.js';
import { AppError } from '../http/errors.js';
import { retryDeadlock } from '../db/errors.js';
import { logger } from '../lib/logger.js';
import {
  createNotification,
  emitNotificationsNew,
  type NotificationRow,
} from '../notifications/notifications.service.js';
import { assertLiveUser } from '../users/live-account.js';

type Deps = Pick<AppDeps, 'db'>;

/** Завершена опублікована гра; інакше 404 (не розкриваємо чернеток). */
async function finishedGame(db: Db, gameId: number) {
  const [g] = await db
    .select({ id: games.id, gmId: games.gmUserId, publishedAt: games.publishedAt })
    .from(games)
    .where(and(eq(games.id, gameId), eq(games.status, 'finished')));
  if (!g || g.publishedAt === null) throw new AppError(404, 'NOT_FOUND');
  return g;
}

/** Блокування в будь-який бік: ні показувати, ні сповіщати. */
const notBlocked = (db: Db | Tx, gmId: number) =>
  notExists(
    db
      .select({ one: sql`1` })
      .from(gmBlacklist)
      .where(
        or(
          and(eq(gmBlacklist.gmUserId, gmId), eq(gmBlacklist.userId, users.id)),
          and(eq(gmBlacklist.gmUserId, users.id), eq(gmBlacklist.userId, gmId)),
        ),
      ),
  );

const livePeople = (db: Db | Tx, gameId: number, gmId: number) =>
  and(
    eq(playAgain.gameId, gameId),
    eq(users.status, 'active'),
    eq(users.isBanned, false),
    notBlocked(db, gmId),
  );

export async function playAgainView(
  deps: Deps,
  userId: number,
  gameId: number,
): Promise<PlayAgainDto> {
  const g = await finishedGame(deps.db, gameId);
  if (g.gmId === userId) {
    const wishers = await deps.db
      .select({ publicId: users.publicId, nickname: users.nickname, avatarUrl: users.avatarUrl })
      .from(playAgain)
      .innerJoin(users, eq(users.id, playAgain.userId))
      .where(livePeople(deps.db, gameId, g.gmId))
      .orderBy(asc(playAgain.createdAt), asc(users.id));
    return { canWish: false, wished: false, wishers };
  }
  const [[mine], played] = await Promise.all([
    deps.db
      .select({ at: playAgain.createdAt })
      .from(playAgain)
      .where(and(eq(playAgain.userId, userId), eq(playAgain.gameId, gameId))),
    wasAtTable(deps.db, userId, gameId),
  ]);
  return { canWish: played, wished: mine !== undefined };
}

async function wasAtTable(db: Db, userId: number, gameId: number): Promise<boolean> {
  const own = await sessionsOfUser(db, userId, new Date());
  return own.some((s) => s.gameId === gameId && s.game.gmId !== userId);
}

export async function setPlayAgain(
  deps: Deps,
  userId: number,
  gameId: number,
  wish: boolean,
): Promise<PlayAgainDto> {
  const g = await finishedGame(deps.db, gameId);
  if (g.gmId === userId) throw new AppError(403, 'FORBIDDEN');
  if (wish && !(await wasAtTable(deps.db, userId, gameId))) throw new AppError(403, 'FORBIDDEN');
  await deps.db.transaction(async (tx) => {
    await assertLiveUser(tx, userId);
    if (wish) {
      await tx
        .insert(playAgain)
        .values({ userId, gameId })
        .onDuplicateKeyUpdate({ set: { userId } });
    } else {
      await tx
        .delete(playAgain)
        .where(and(eq(playAgain.userId, userId), eq(playAgain.gameId, gameId)));
    }
  });
  return playAgainView(deps, userId, gameId);
}

/** Після публікації (окремою транзакцією: порядок блокувань — користувачі). Збій публікації не псує. */
export async function announcePlayAgain(
  deps: Pick<AppDeps, 'db' | 'env'> & Partial<Pick<AppDeps, 'realtime'>>,
  gameId: number,
  now: Date,
): Promise<void> {
  try {
    const [game] = await deps.db
      .select({
        id: games.id,
        title: games.title,
        gmUserId: games.gmUserId,
        clonedFrom: games.clonedFrom,
        ageRating: games.ageRating,
      })
      .from(games)
      .where(eq(games.id, gameId));
    if (!game) return;
    const rows = await retryDeadlock(() =>
      deps.db.transaction((tx) => notifyPlayAgain(deps, tx, game, now)),
    );
    emitNotificationsNew(deps, rows);
  } catch (err) {
    logger.error({ err }, `play again: game ${gameId} not announced`);
  }
}

/**
 * Опубліковано копію гри (`clonedFrom`): тим, хто хотів зіграти ще, — одне сповіщення. Вік,
 * блокування, бан — без нього. Рядки позначаються, тож удруге не піде.
 */
async function notifyPlayAgain(
  deps: Pick<AppDeps, 'env'>,
  tx: Tx,
  game: {
    id: number;
    title: string;
    gmUserId: number;
    clonedFrom: number | null;
    ageRating: (typeof games.$inferSelect)['ageRating'];
  },
  now: Date,
): Promise<NotificationRow[]> {
  if (game.clonedFrom === null) return [];
  const [gm] = await tx
    .select({ publicId: users.publicId, nickname: users.nickname })
    .from(users)
    .where(eq(users.id, game.gmUserId));
  const people = await tx
    .select({ userId: users.id, birthDate: users.birthDate, timezone: users.timezone })
    .from(playAgain)
    .innerJoin(users, eq(users.id, playAgain.userId))
    .where(and(livePeople(tx, game.clonedFrom, game.gmUserId), isNull(playAgain.notifiedAt)));
  const fit = people.filter((p) =>
    meetsAgeRating(
      p.birthDate ? ageOn(p.birthDate, localDate(now, p.timezone)) : null,
      game.ageRating,
    ),
  );
  if (fit.length === 0) return [];
  await tx
    .update(playAgain)
    .set({ notifiedAt: now })
    .where(
      and(
        eq(playAgain.gameId, game.clonedFrom),
        inArray(
          playAgain.userId,
          fit.map((p) => p.userId),
        ),
      ),
    );
  const out: NotificationRow[] = [];
  for (const p of fit) {
    const n = await createNotification(deps, tx, {
      userId: p.userId,
      type: 'game.play_again',
      category: 'games',
      params: { gameId: game.id, gameTitle: game.title, actor: gm ?? null },
      entityType: 'game',
      entityId: game.id,
    });
    if (n) out.push(n);
  }
  return out;
}
