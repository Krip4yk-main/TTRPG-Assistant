import { and, count, desc, eq, inArray, sql } from 'drizzle-orm';
import {
  PLAYER_REQUEST_DAYS,
  playerRequestInputSchema,
  type GameInviteDto,
  type MyPlayerRequestDto,
} from '@nri/shared';
import type { AppDeps } from '../app.js';
import {
  gameBans,
  gameInvites,
  games,
  gameSystems,
  genres,
  gmBlacklist,
  playerRequests,
  users,
} from '../db/schema/index.js';
import { acceptsApplications } from './open-game.js';
import { AppError } from '../http/errors.js';
import { lookingTarget, syncTextAlerts } from '../text-guard/alerts.js';
import { assertPublicText } from '../text-guard/texts.js';
import { assertLiveUser } from '../users/live-account.js';

type Deps = Pick<AppDeps, 'db'>;
const DAY = 86_400_000;

/** Заявка неможлива: блокування в будь-який бік чи бан у грі (людині — просто «набір закрито»). */
const closedFor = (userId: number) =>
  sql<number>`(exists (select 1 from ${gmBlacklist} where (${gmBlacklist.gmUserId} = ${games.gmUserId} and ${gmBlacklist.userId} = ${userId}) or (${gmBlacklist.gmUserId} = ${userId} and ${gmBlacklist.userId} = ${games.gmUserId})) or exists (select 1 from ${gameBans} where ${gameBans.gameId} = ${games.id} and ${gameBans.userId} = ${userId}))`;

async function myInvites(deps: Deps, userId: number): Promise<GameInviteDto[]> {
  const rows = await deps.db
    .select({ invite: gameInvites, game: games, gm: users, closed: closedFor(userId) })
    .from(gameInvites)
    .innerJoin(games, eq(games.id, gameInvites.gameId))
    .innerJoin(users, eq(users.id, games.gmUserId))
    .where(eq(gameInvites.userId, userId))
    .orderBy(desc(gameInvites.createdAt), desc(gameInvites.gameId))
    .limit(50);
  return rows.map(({ invite, game, gm, closed }) => {
    const gone = gm.status === 'deleted';
    return {
      gameId: game.id,
      title: game.title,
      gm: {
        publicId: gm.publicId,
        nickname: gone ? null : gm.nickname,
        avatarUrl: gone ? null : gm.avatarUrl,
      },
      status: invite.status,
      createdAt: invite.createdAt.toISOString(),
      open: acceptsApplications(game) && !gone && !Number(closed),
      gameStatus: game.status,
    };
  });
}

export async function myRequest(
  deps: Deps,
  userId: number,
  now = new Date(),
): Promise<MyPlayerRequestDto> {
  const [[row], invites] = await Promise.all([
    deps.db.select().from(playerRequests).where(eq(playerRequests.userId, userId)),
    myInvites(deps, userId),
  ]);
  if (!row) return { request: null, status: 'none', expiresAt: null, invites };
  const { systemIds, genreIds, excludeSystemIds, excludeGenreIds } = row;
  const { format, city, kind, language, freeOnly, about } = row;
  return {
    request: {
      systemIds,
      genreIds,
      excludeSystemIds,
      excludeGenreIds,
      format,
      city,
      kind,
      language,
      freeOnly,
      about,
    },
    status: row.paused ? 'paused' : row.expiresAt <= now ? 'expired' : 'active',
    expiresAt: row.expiresAt.toISOString(),
    invites,
  };
}

async function assertRefs(deps: Deps, systemIds: number[], genreIds: number[]): Promise<void> {
  const [[s], [g]] = await Promise.all([
    systemIds.length
      ? deps.db.select({ n: count() }).from(gameSystems).where(inArray(gameSystems.id, systemIds))
      : [{ n: 0 }],
    genreIds.length
      ? deps.db.select({ n: count() }).from(genres).where(inArray(genres.id, genreIds))
      : [{ n: 0 }],
  ]);
  if (s!.n !== systemIds.length)
    throw new AppError(400, 'VALIDATION', { reason: 'UNKNOWN_SYSTEM' });
  if (g!.n !== genreIds.length) throw new AppError(400, 'VALIDATION', { reason: 'UNKNOWN_GENRE' });
}

/** Зберегти (і поновити строк): запит знову активний. */
export async function saveRequest(
  deps: Deps,
  userId: number,
  body: unknown,
): Promise<MyPlayerRequestDto> {
  const input = playerRequestInputSchema.parse(body);
  await assertRefs(
    deps,
    [...new Set([...input.systemIds, ...input.excludeSystemIds])],
    [...new Set([...input.genreIds, ...input.excludeGenreIds])],
  );
  const now = new Date();
  const city = input.format === 'online' ? null : input.city;
  await deps.db.transaction(async (tx) => {
    await assertLiveUser(tx, userId);
    const [before] = await tx
      .select({ about: playerRequests.about })
      .from(playerRequests)
      .where(eq(playerRequests.userId, userId));
    assertPublicText('looking', input.about, before?.about);
    const set = {
      ...input,
      city,
      paused: false,
      expiresAt: new Date(now.getTime() + PLAYER_REQUEST_DAYS * DAY),
      updatedAt: now,
    };
    await tx
      .insert(playerRequests)
      .values({ userId, ...set })
      .onDuplicateKeyUpdate({ set });
  });
  await syncTextAlerts(deps, lookingTarget(userId));
  return myRequest(deps, userId);
}

export async function pauseRequest(deps: Deps, userId: number): Promise<MyPlayerRequestDto> {
  await deps.db
    .update(playerRequests)
    .set({ paused: true })
    .where(and(eq(playerRequests.userId, userId)));
  return myRequest(deps, userId);
}

export async function removeRequest(deps: Deps, userId: number): Promise<MyPlayerRequestDto> {
  await deps.db.delete(playerRequests).where(eq(playerRequests.userId, userId));
  await syncTextAlerts(deps, lookingTarget(userId));
  return myRequest(deps, userId);
}
