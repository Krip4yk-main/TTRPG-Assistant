import { and, count, eq, gte, isNull, or } from 'drizzle-orm';
import {
  ageOn,
  INVITES_PER_DAY,
  localDate,
  meetsAgeRating,
  type InviteStatus,
  type MyInviteDto,
} from '@nri/shared';
import type { AppDeps } from '../app.js';
import type { Tx } from '../applications/applications.rules.js';
import type { Db } from '../db/client.js';
import { isDuplicateKey, retryDeadlock } from '../db/errors.js';
import {
  gameApplications,
  gameBans,
  gameInvites,
  gameMembers,
  games,
  gmBlacklist,
  playerRequests,
  users,
} from '../db/schema/index.js';
import { listedGamePredicate } from '../games/games.search.js';
import { acceptsApplications } from './open-game.js';
import { AppError } from '../http/errors.js';
import {
  createNotification,
  emitNotificationsNew,
} from '../notifications/notifications.service.js';

type Deps = Pick<AppDeps, 'db' | 'env'> & Partial<Pick<AppDeps, 'realtime'>>;
const DAY = 86_400_000;

/** Скільки запрошень майстер надіслав за останню добу. */
export async function invitesLeft(db: Db | Tx, gmId: number, now: Date) {
  const [r] = await db
    .select({ n: count() })
    .from(gameInvites)
    .innerJoin(games, eq(games.id, gameInvites.gameId))
    .where(
      and(eq(games.gmUserId, gmId), gte(gameInvites.createdAt, new Date(now.getTime() - DAY))),
    );
  return { used: r?.n ?? 0 };
}

/**
 * Запросити людину зі списку «Шукають гру» на свою гру. Немає в списку (призупинила, строк,
 * блокування, бан, вік, уже в грі) — 403 `INVITE_NOT_ALLOWED` без подробиць; уже запрошено (чи
 * відмовилась) — 409 `INVITE_EXISTS`; понад `INVITES_PER_DAY` — 429 `INVITE_LIMIT`.
 */
export async function invitePlayer(
  deps: Deps,
  gmId: number,
  publicId: string,
  gameId: number,
): Promise<void> {
  const now = new Date();
  const no = () => new AppError(403, 'INVITE_NOT_ALLOWED');
  const note = await retryDeadlock(() =>
    deps.db.transaction(async (tx) => {
      const [game] = await tx.select().from(games).where(eq(games.id, gameId)).for('share');
      if (!game || game.gmUserId !== gmId) throw new AppError(404, 'NOT_FOUND');
      const [listed] = await tx
        .select({ id: games.id })
        .from(games)
        .where(and(eq(games.id, gameId), listedGamePredicate(now)));
      if (game.status !== 'recruiting' || !listed || !acceptsApplications(game, now)) {
        throw new AppError(409, 'APPLICATION_CLOSED');
      }
      // Рядок майстра серіалізує його запрошення: межа на добу рахується чесно.
      const [gm] = await tx.select().from(users).where(eq(users.id, gmId)).for('update');
      if (!gm || gm.status !== 'active') throw new AppError(401, 'UNAUTHENTICATED');
      if (gm.isBanned) throw new AppError(403, 'ACCOUNT_BANNED');
      if ((await invitesLeft(tx, gmId, now)).used >= INVITES_PER_DAY) {
        throw new AppError(429, 'INVITE_LIMIT');
      }
      const [u] = await tx
        .select({ user: users, request: playerRequests })
        .from(users)
        .innerJoin(playerRequests, eq(playerRequests.userId, users.id))
        .where(eq(users.publicId, publicId))
        // Стирання чи пауза, що саме тривають: дочекатись і звірити вже нове.
        .for('share');
      if (!u || u.user.id === gmId) throw no();
      const { user, request } = u;
      if (user.status !== 'active' || user.isBanned) throw no();
      if (request.paused || request.expiresAt <= now) throw no();
      const age = user.birthDate ? ageOn(user.birthDate, localDate(now, user.timezone)) : null;
      if (!meetsAgeRating(age, game.ageRating)) throw no();
      const [[block], [ban], [member], [app]] = await Promise.all([
        tx
          .select({ id: gmBlacklist.userId })
          .from(gmBlacklist)
          .where(
            or(
              and(eq(gmBlacklist.gmUserId, gmId), eq(gmBlacklist.userId, user.id)),
              and(eq(gmBlacklist.gmUserId, user.id), eq(gmBlacklist.userId, gmId)),
            ),
          ),
        tx
          .select({ id: gameBans.userId })
          .from(gameBans)
          .where(and(eq(gameBans.gameId, gameId), eq(gameBans.userId, user.id))),
        tx
          .select({ id: gameMembers.userId })
          .from(gameMembers)
          .where(
            and(
              eq(gameMembers.gameId, gameId),
              eq(gameMembers.userId, user.id),
              isNull(gameMembers.leftAt),
            ),
          ),
        tx
          .select({ id: gameApplications.id })
          .from(gameApplications)
          .where(
            and(
              eq(gameApplications.gameId, gameId),
              eq(gameApplications.userId, user.id),
              eq(gameApplications.status, 'pending'),
            ),
          ),
      ]);
      if (block || ban || member || app) throw no();
      try {
        await tx.insert(gameInvites).values({ gameId, userId: user.id, createdAt: now });
      } catch (err) {
        if (isDuplicateKey(err)) throw new AppError(409, 'INVITE_EXISTS');
        throw err;
      }
      return createNotification(deps, tx, {
        userId: user.id,
        type: 'game.invited',
        category: 'applications',
        params: {
          gameId,
          gameTitle: game.title,
          actor: { publicId: gm.publicId, nickname: gm.nickname },
        },
        entityType: 'game',
        entityId: gameId,
      });
    }),
  );
  if (note) emitNotificationsNew(deps, [note]);
}

export async function myInvite(
  deps: Pick<AppDeps, 'db'>,
  userId: number,
  gameId: number,
): Promise<MyInviteDto> {
  const [r] = await deps.db
    .select({ status: gameInvites.status })
    .from(gameInvites)
    .where(and(eq(gameInvites.gameId, gameId), eq(gameInvites.userId, userId)));
  return { invite: r?.status ?? null };
}

/** Відхилити своє запрошення; не очікує — 404. */
export async function declineInvite(
  deps: Pick<AppDeps, 'db'>,
  userId: number,
  gameId: number,
): Promise<MyInviteDto> {
  const [res] = await deps.db
    .update(gameInvites)
    .set({ status: 'declined' satisfies InviteStatus, decidedAt: new Date() })
    .where(
      and(
        eq(gameInvites.gameId, gameId),
        eq(gameInvites.userId, userId),
        eq(gameInvites.status, 'pending'),
      ),
    );
  if (res.affectedRows === 0) throw new AppError(404, 'NOT_FOUND');
  return myInvite(deps, userId, gameId);
}

/** Подано заявку: запрошення (якщо є) прийнято. `true` — воно чекало саме на цю заявку. */
export async function acceptInvite(
  tx: Tx,
  gameId: number,
  userId: number,
  now: Date,
): Promise<boolean> {
  const [row] = await tx
    .select({ status: gameInvites.status })
    .from(gameInvites)
    .where(and(eq(gameInvites.gameId, gameId), eq(gameInvites.userId, userId)));
  if (!row || row.status === 'accepted') return false;
  await tx
    .update(gameInvites)
    .set({ status: 'accepted', decidedAt: now })
    .where(and(eq(gameInvites.gameId, gameId), eq(gameInvites.userId, userId)));
  return row.status === 'pending';
}
