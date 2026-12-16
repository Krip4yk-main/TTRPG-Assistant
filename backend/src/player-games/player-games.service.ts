import {
  and,
  asc,
  desc,
  eq,
  exists,
  gt,
  inArray,
  isNotNull,
  isNull,
  ne,
  or,
  sql,
} from 'drizzle-orm';
import {
  earlierSessionsCursor,
  earlierSessionsQuerySchema,
  isRestrictedGame,
  PLAYER_UPCOMING_MAX,
  type GameCardDto,
  type GameStatus,
  type PlayerArchiveDto,
  type PlayerGamesDto,
  type PlayerSessionDto,
  type RestrictedGameDto,
} from '@nri/shared';
import type { AppDeps } from '../app.js';
import { gameMembers, games, gameSessions, sessionRsvp, users } from '../db/schema/index.js';
import { hideRestricted } from '../games/games.search.js';
import {
  loadGames,
  PROFILE_GAME_STATUSES,
  toCardDto,
  viewerById,
  type Loaded,
} from '../games/games.service.js';
import { toCardView, type Viewer } from '../games/games.visibility.js';
import { autoSinceOf, toSessionDto } from '../sessions/sessions.service.js';
import { xCardFor } from '../sessions/x-card.js';
import { seenFor } from '../views/views.service.js';

/** Статуси, у яких гра ще триває (пауза — теж: учасник лишається в грі). */
const CURRENT_STATUSES: GameStatus[] = ['recruiting', 'started', 'paused'];
const DAY_MS = 86_400_000;

/** «Мої ігри» гравця. Сесії матеріалізує щоденний джоб — тут лише читання. */
export async function getPlayerGames(deps: AppDeps, userId: number): Promise<PlayerGamesDto> {
  const now = new Date();
  const viewer = await viewerById(deps, userId);
  const [upcoming, current, archive] = await Promise.all([
    upcomingSessions(deps, userId, viewer, now),
    currentGames(deps, userId, viewer, now),
    archivePage(deps, userId, viewer, now, {}),
  ]);
  return { upcoming, current, archive };
}

export async function getPlayerArchive(
  deps: AppDeps,
  userId: number,
  query: unknown,
): Promise<PlayerArchiveDto> {
  return archivePage(deps, userId, await viewerById(deps, userId), new Date(), query);
}

/** Глядач — активний учасник гри (рядок `games` зовнішнього запиту). */
const activeMember = (deps: AppDeps, userId: number) =>
  exists(
    deps.db
      .select({ one: sql`1` })
      .from(gameMembers)
      .where(
        and(
          eq(gameMembers.gameId, games.id),
          eq(gameMembers.userId, userId),
          isNull(gameMembers.leftAt),
        ),
      ),
  );

async function upcomingSessions(
  deps: AppDeps,
  userId: number,
  viewer: Viewer,
  now: Date,
): Promise<PlayerSessionDto[]> {
  const rows = await deps.db
    .select({
      s: gameSessions,
      game: games,
      gmPublicId: users.publicId,
      gmNickname: users.nickname,
      gmAvatarUrl: users.avatarUrl,
      gmIsBanned: users.isBanned,
      rsvp: sessionRsvp.status,
    })
    .from(gameSessions)
    .innerJoin(games, eq(games.id, gameSessions.gameId))
    .innerJoin(users, eq(users.id, games.gmUserId))
    .leftJoin(
      sessionRsvp,
      and(eq(sessionRsvp.sessionId, gameSessions.id), eq(sessionRsvp.userId, userId)),
    )
    .where(
      and(
        activeMember(deps, userId),
        ne(games.gmUserId, userId),
        inArray(games.status, ['recruiting', 'started']),
        isNotNull(games.publishedAt),
        // Сторінка гри, недоступної за віком, сесій теж не показує.
        hideRestricted(viewer, now),
        eq(gameSessions.status, 'scheduled'),
        // Найдовше вікно (12 год) + тривалість (12 год) — доба: груба межа під індекс.
        gt(gameSessions.startsAt, new Date(now.getTime() - DAY_MS)),
        sql`date_add(${gameSessions.startsAt}, interval (coalesce(${gameSessions.startWindowMinutes}, 0) + ${gameSessions.durationMinutes}) minute) > ${now}`,
      ),
    )
    .orderBy(asc(gameSessions.startsAt), asc(gameSessions.id))
    .limit(PLAYER_UPCOMING_MAX);
  const seen = await seenFor(
    deps,
    userId,
    'session',
    rows.map((r) => r.s),
  );
  return rows.map(({ s, game: g, rsvp, ...gm }) => ({
    session: toSessionDto(
      s,
      seen.get(s.id) ?? 'new',
      { myRsvp: rsvp, rsvpSummary: null },
      xCardFor(g, userId),
      false,
      autoSinceOf(g),
    ),
    game: {
      id: g.id,
      title: g.title,
      coverUrl: g.coverUrl,
      gm: {
        publicId: gm.gmPublicId,
        nickname: gm.gmNickname,
        avatarUrl: gm.gmAvatarUrl,
        ...(gm.gmIsBanned ? { blocked: true as const } : {}),
      },
      format: g.format,
      city: g.city,
      kind: g.kind,
      timezone: g.timezone,
      ageRating: g.ageRating,
    },
  }));
}

const card = (l: Loaded, viewer: Viewer, now: Date): GameCardDto | RestrictedGameDto =>
  toCardView(toCardDto(l, now), l.row.gmUserId, viewer, now);

async function currentGames(
  deps: AppDeps,
  userId: number,
  viewer: Viewer,
  now: Date,
): Promise<PlayerGamesDto['current']> {
  const loaded = await loadGames(
    deps,
    and(
      activeMember(deps, userId),
      ne(games.gmUserId, userId),
      inArray(games.status, CURRENT_STATUSES),
      isNotNull(games.publishedAt),
    ),
    [desc(games.id)],
  );
  const at = (g: GameCardDto | RestrictedGameDto) =>
    isRestrictedGame(g) || g.nextSessionAt === null ? Infinity : Date.parse(g.nextSessionAt);
  return loaded
    .map((l) => card(l, viewer, now))
    .sort((a, b) => {
      const [x, y] = [at(a), at(b)];
      return x === y ? b.id - a.id : x - y;
    });
}

/**
 * Архів: завершені й скасовані ігри учасника та всі, де він уже не учасник. Картка — та сама, що
 * в історії власного профілю (`listProfileGames`): колишньому учаснику нічого зверх публічного.
 * Порядок — за `endedAt` (не змінюється), тож сторінки стабільні.
 */
async function archivePage(
  deps: AppDeps,
  userId: number,
  viewer: Viewer,
  now: Date,
  query: unknown,
): Promise<PlayerArchiveDto> {
  // Той самий курсор «час_id», що в раніших сесіях.
  const { cursor, limit } = earlierSessionsQuerySchema.parse(query);
  const m = deps.db
    .select({
      gameId: gameMembers.gameId,
      active: sql<number>`max(${gameMembers.leftAt} is null)`.as('is_active'),
      leftAt: sql<Date>`max(${gameMembers.leftAt})`.as('last_left_at'),
    })
    .from(gameMembers)
    .where(eq(gameMembers.userId, userId))
    .groupBy(gameMembers.gameId)
    .as('m');
  const endedAt =
    sql`(case when ${m.active} = 1 then coalesce(${games.finishedAt}, ${games.cancelledAt}, ${games.createdAt}) else ${m.leftAt} end)`.mapWith(
      gameMembers.leftAt,
    );
  const at = cursor && new Date(cursor.startsAtMs);
  const rows = await deps.db
    .select({ id: games.id, active: m.active, endedAt })
    .from(m)
    .innerJoin(games, eq(games.id, m.gameId))
    .where(
      and(
        ne(games.gmUserId, userId),
        isNotNull(games.publishedAt),
        inArray(games.status, PROFILE_GAME_STATUSES),
        or(sql`${m.active} = 0`, inArray(games.status, ['finished', 'cancelled'])),
        cursor
          ? or(
              sql`${endedAt} < ${at}`,
              and(sql`${endedAt} = ${at}`, sql`${games.id} < ${cursor.id}`),
            )
          : undefined,
      ),
    )
    .orderBy(desc(endedAt), desc(games.id))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  const loaded = page.length
    ? await loadGames(
        deps,
        inArray(
          games.id,
          page.map((r) => r.id),
        ),
      )
    : [];
  const byId = new Map(loaded.map((l) => [l.row.id, l]));
  const last = page.at(-1);
  return {
    items: page.flatMap((r) => {
      const l = byId.get(r.id);
      if (!l) return [];
      return [
        {
          game: card(l, viewer, now),
          former: Number(r.active) === 0,
          endedAt: r.endedAt.toISOString(),
        },
      ];
    }),
    nextCursor:
      rows.length > limit && last
        ? earlierSessionsCursor({ startsAt: last.endedAt.toISOString(), id: last.id })
        : null,
  };
}
