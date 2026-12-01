import { and, asc, eq, inArray, isNull, notExists, or, sql } from 'drizzle-orm';
import { ageOn, localDate, meetsAgeRating, type PlayAgainDto } from '@nri/shared';
import { sessionsOfUser } from '../achievements/facts.js';
import type { AppDeps } from '../app.js';
import type { Tx } from '../applications/applications.rules.js';
import type { Db } from '../db/client.js';
import { gameBans, games, gmBlacklist, playAgain, users } from '../db/schema/index.js';
import { AppError } from '../http/errors.js';
import { retryDeadlock } from '../db/errors.js';
import { enqueue } from '../jobs/queue.js';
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
    .where(and(eq(games.id, gameId), eq(games.status, 'finished'), eq(games.closedByAdmin, false)));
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
    notExists(
      db
        .select({ one: sql`1` })
        .from(gameBans)
        .where(and(eq(gameBans.gameId, gameId), eq(gameBans.userId, users.id))),
    ),
    // Уже сповіщене бажання здійснене: просити ще — натиснути знову.
    isNull(playAgain.notifiedAt),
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
      .where(
        and(
          eq(playAgain.userId, userId),
          eq(playAgain.gameId, gameId),
          isNull(playAgain.notifiedAt),
        ),
      ),
    wasAtTable(deps.db, userId, gameId),
  ]);
  return { canWish: played, wished: mine !== undefined };
}

async function wasAtTable(db: Db, userId: number, gameId: number): Promise<boolean> {
  const [ban] = await db
    .select({ id: gameBans.userId })
    .from(gameBans)
    .where(and(eq(gameBans.gameId, gameId), eq(gameBans.userId, userId)));
  if (ban) return false;
  return (await sessionsOfUser(db, userId, new Date(), gameId)).length > 0;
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
        .onDuplicateKeyUpdate({ set: { notifiedAt: null, createdAt: new Date() } });
    } else {
      await tx
        .delete(playAgain)
        .where(and(eq(playAgain.userId, userId), eq(playAgain.gameId, gameId)));
    }
  });
  return playAgainView(deps, userId, gameId);
}

export const PLAY_AGAIN_JOB = 'chronicle.play-again';

/** Публікація копії: джоб у тій самій транзакції, тож сповіщення не загубиться. */
export const enqueuePlayAgain = (tx: Tx, gameId: number) =>
  enqueue(
    { db: tx },
    { type: PLAY_AGAIN_JOB, payload: { gameId }, uniqueKey: `play-again:${gameId}` },
  );

/** Сповістити охочих про опубліковану копію (джоб; порядок блокувань — користувачі першими). */
export async function announcePlayAgain(
  deps: Pick<AppDeps, 'db' | 'env'> & Partial<Pick<AppDeps, 'realtime'>>,
  gameId: number,
  now = new Date(),
): Promise<void> {
  const [game] = await deps.db
    .select({
      id: games.id,
      title: games.title,
      gmUserId: games.gmUserId,
      clonedFrom: games.clonedFrom,
      ageRating: games.ageRating,
      status: games.status,
    })
    .from(games)
    .where(eq(games.id, gameId));
  if (!game || (game.status !== 'recruiting' && game.status !== 'started')) return;
  const rows = await retryDeadlock(() =>
    deps.db.transaction((tx) => notifyPlayAgain(deps, tx, game, now)),
  );
  emitNotificationsNew(deps, rows);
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
    .where(livePeople(tx, game.clonedFrom, game.gmUserId));
  const suitable = people.filter((p) =>
    meetsAgeRating(
      p.birthDate ? ageOn(p.birthDate, localDate(now, p.timezone)) : null,
      game.ageRating,
    ),
  );
  if (suitable.length === 0) return [];
  // Людей — першими й за id; бажання — свіжі під блокуванням: паралельна копія не сповістить удруге.
  const ids = suitable.map((p) => p.userId).sort((a, b) => a - b);
  await tx
    .select({ id: users.id })
    .from(users)
    .where(inArray(users.id, ids))
    .orderBy(asc(users.id))
    .for('share');
  const locked = await tx
    .select({ userId: playAgain.userId })
    .from(playAgain)
    .where(
      and(
        eq(playAgain.gameId, game.clonedFrom),
        inArray(playAgain.userId, ids),
        isNull(playAgain.notifiedAt),
      ),
    )
    .orderBy(asc(playAgain.userId))
    .for('update');
  const still = new Set(locked.map((r) => r.userId));
  const fit = suitable.filter((p) => still.has(p.userId));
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
