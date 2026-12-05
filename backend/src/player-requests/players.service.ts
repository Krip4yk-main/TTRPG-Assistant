import { and, asc, desc, eq, gt, inArray, ne, notExists, or, sql } from 'drizzle-orm';
import {
  ageOn,
  availabilityFit,
  expandOccurrences,
  INVITES_PER_DAY,
  localDate,
  meetsAgeRating,
  PLAYER_REQUEST_CITY_AGE,
  subtractSlots,
  type PlayerCandidateDto,
  type PlayerMatch,
  type PlayersDto,
  type Weekday,
} from '@nri/shared';
import type { AppDeps } from '../app.js';
import {
  availabilityBusyDates,
  availabilityDays,
  availabilityBusySlots,
  availabilitySlots,
  gameApplications,
  gameBans,
  gameInvites,
  gameMembers,
  games,
  gmBlacklist,
  playerRequests,
  users,
} from '../db/schema/index.js';
import { acceptsApplications } from './open-game.js';
import { listedGamePredicate } from '../games/games.search.js';
import { AppError } from '../http/errors.js';
import { invitesLeft } from './invites.service.js';

type Deps = Pick<AppDeps, 'db'>;
type GameRow = typeof games.$inferSelect;
const DAY = 86_400_000;
const FIT_DAYS = 28;
/** Скільки запитів переглядаємо й скільки показуємо. */
const SCAN = 500;
const SHOWN = 100;

/** Ігри майстра з відкритим набором. */
export async function openGamesOf(deps: Deps, userId: number, now: Date): Promise<GameRow[]> {
  const rows = await deps.db
    .select()
    .from(games)
    .where(
      and(eq(games.gmUserId, userId), eq(games.status, 'recruiting'), listedGamePredicate(now)),
    )
    .orderBy(asc(games.startsAt), asc(games.id));
  return rows.filter((g) => acceptsApplications(g));
}

/**
 * Список «Шукають гру»: лише майстрові з відкритим набором (без нього — 200 з порожніми `games`,
 * сторінка пояснює, коли список відкривається; не 403 — це звичайний стан, а не помилка).
 * Без вибраної гри — перша з його ігор.
 * Заблоковані (у будь-який бік), забанені, видалені, учасники, заявники й молодші за позначку гри
 * не показуються.
 */
export async function listPlayers(
  deps: Deps,
  gmId: number,
  wantedGame: number | null,
  now = new Date(),
): Promise<PlayersDto> {
  const own = await openGamesOf(deps, gmId, now);
  if (own.length === 0) return { games: [], gameId: null, players: [], invitesLeft: 0 };
  const game = wantedGame === null ? own[0]! : own.find((g) => g.id === wantedGame);
  if (!game) throw new AppError(404, 'NOT_FOUND');
  const none = (q: Parameters<typeof notExists>[0]) => notExists(q);
  const one = { one: sql`1` };
  const rows = await deps.db
    .select({ r: playerRequests, u: users, invite: gameInvites.status })
    .from(playerRequests)
    .innerJoin(users, eq(users.id, playerRequests.userId))
    .leftJoin(
      gameInvites,
      and(eq(gameInvites.userId, playerRequests.userId), eq(gameInvites.gameId, game.id)),
    )
    .where(
      and(
        eq(playerRequests.paused, false),
        gt(playerRequests.expiresAt, now),
        ne(playerRequests.userId, gmId),
        eq(users.status, 'active'),
        eq(users.isBanned, false),
        none(
          deps.db
            .select(one)
            .from(gmBlacklist)
            .where(
              or(
                and(eq(gmBlacklist.gmUserId, gmId), eq(gmBlacklist.userId, users.id)),
                and(eq(gmBlacklist.gmUserId, users.id), eq(gmBlacklist.userId, gmId)),
              ),
            ),
        ),
        none(
          deps.db
            .select(one)
            .from(gameBans)
            .where(and(eq(gameBans.gameId, game.id), eq(gameBans.userId, users.id))),
        ),
        none(
          deps.db
            .select(one)
            .from(gameMembers)
            .where(
              and(
                eq(gameMembers.gameId, game.id),
                eq(gameMembers.userId, users.id),
                sql`${gameMembers.leftAt} is null`,
              ),
            ),
        ),
        none(
          deps.db
            .select(one)
            .from(gameApplications)
            .where(
              and(
                eq(gameApplications.gameId, game.id),
                eq(gameApplications.userId, users.id),
                eq(gameApplications.status, 'pending'),
              ),
            ),
        ),
      ),
    )
    .orderBy(desc(playerRequests.updatedAt), desc(playerRequests.userId))
    .limit(SCAN);

  const ageOf = (u: typeof users.$inferSelect) =>
    u.birthDate ? ageOn(u.birthDate, localDate(now, u.timezone)) : null;
  const fit = rows.filter((x) => meetsAgeRating(ageOf(x.u), game.ageRating));
  const time = await timeFits(
    deps,
    game,
    fit.map((x) => ({ id: x.u.id, timezone: x.u.timezone })),
    now,
  );
  const players = fit
    .map(({ r, u, invite }, i): { dto: PlayerCandidateDto; score: number; i: number } => {
      // Схованого міста немає і в збігу: за ним його можна було б угадати.
      const city = (ageOf(u) ?? 0) >= PLAYER_REQUEST_CITY_AGE ? r.city : null;
      const match = matchOf({ ...r, city }, game, time.get(u.id) ?? 'unknown');
      return {
        i,
        score: scoreOf(match),
        dto: {
          player: { publicId: u.publicId, nickname: u.nickname, avatarUrl: u.avatarUrl },
          systemIds: r.systemIds,
          genreIds: r.genreIds,
          excludeSystemIds: r.excludeSystemIds,
          excludeGenreIds: r.excludeGenreIds,
          format: r.format,
          city,
          kind: r.kind,
          language: r.language,
          freeOnly: r.freeOnly,
          about: r.about,
          match,
          invite: invite ?? null,
        },
      };
    })
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .slice(0, SHOWN)
    .map((x) => x.dto);
  return {
    games: own.map((g) => ({ id: g.id, title: g.title })),
    gameId: game.id,
    players,
    invitesLeft: Math.max(0, INVITES_PER_DAY - (await invitesLeft(deps.db, gmId, now)).used),
  };
}

function matchOf(
  r: typeof playerRequests.$inferSelect,
  game: GameRow,
  time: PlayerMatch['time'],
): PlayerMatch {
  const city = (s: string | null) => s?.trim().toLowerCase() ?? '';
  const place =
    r.format === null && !r.city
      ? null
      : (r.format === null || r.format === game.format) &&
        (game.format === 'online' || !r.city || city(r.city) === city(game.city));
  // «Не хочу» перемагає; без «хочу» гра не з виключених — байдуже (null).
  const system =
    game.systemId !== null && r.excludeSystemIds.includes(game.systemId)
      ? false
      : r.systemIds.length
        ? game.systemId !== null && r.systemIds.includes(game.systemId)
        : null;
  const genre = r.excludeGenreIds.includes(game.genreId)
    ? false
    : r.genreIds.length
      ? r.genreIds.includes(game.genreId)
      : null;
  return {
    system,
    genre,
    format: place,
    kind: r.kind === null ? null : r.kind === game.kind,
    language: r.language === null ? null : r.language === game.language,
    price: r.freeOnly ? game.priceUah === null : null,
    time,
  };
}

/** Збіг — плюс, розбіжність — мінус; байдуже — нуль. Система й час важать більше. */
function scoreOf(m: PlayerMatch): number {
  const v = (x: boolean | null, weight = 1) => (x === null ? 0 : x ? weight : -weight);
  const time = { yes: 3, part: 1, unknown: 0, no: -3 }[m.time];
  return (
    v(m.system, 3) +
    v(m.genre, 2) +
    v(m.format, 3) +
    v(m.kind) +
    v(m.language, 2) +
    v(m.price, 2) +
    time
  );
}

function byUser<T extends { userId: number }>(rows: readonly T[]): Map<number, T[]> {
  const out = new Map<number, T[]>();
  for (const r of rows) {
    const list = out.get(r.userId);
    if (list) list.push(r);
    else out.set(r.userId, [r]);
  }
  return out;
}

/** Чи вільні люди в час гри найближчі 4 тижні — одним набором запитів. */
async function timeFits(
  deps: Deps,
  game: GameRow,
  people: readonly { id: number; timezone: string }[],
  now: Date,
): Promise<Map<number, PlayerMatch['time']>> {
  const out = new Map<number, PlayerMatch['time']>();
  if (people.length === 0 || game.startsAt === null) return out;
  const ids = people.map((p) => p.id);
  const [slots, busy, dates, specialDays] = await Promise.all([
    deps.db.select().from(availabilitySlots).where(inArray(availabilitySlots.userId, ids)),
    deps.db.select().from(availabilityBusySlots).where(inArray(availabilityBusySlots.userId, ids)),
    deps.db.select().from(availabilityBusyDates).where(inArray(availabilityBusyDates.userId, ids)),
    deps.db.select().from(availabilityDays).where(inArray(availabilityDays.userId, ids)),
  ]);
  const occ = expandOccurrences(
    {
      startsAt: game.startsAt.toISOString(),
      durationMinutes: game.durationMinutes,
      recurrence: game.recurrence,
      weekdays: game.weekdays,
      timezone: game.timezone,
    },
    now,
    new Date(Math.max(now.getTime(), game.startsAt.getTime()) + FIT_DAYS * DAY),
  );
  if (occ.length === 0) return out;
  const slotsOf = byUser(slots);
  const busyOf = byUser(busy);
  const datesOf = byUser(dates);
  const daysOf = byUser(specialDays);
  const week = (rows: typeof slots | undefined) =>
    (rows ?? []).map((s) => ({
      weekday: s.weekday as Weekday,
      startMin: s.startMin,
      endMin: s.endMin,
    }));
  for (const p of people) {
    const free = week(slotsOf.get(p.id));
    const busySlots = subtractSlots(week(busyOf.get(p.id)), free);
    const busyDates = (datesOf.get(p.id) ?? []).map((d) => d.date);
    const days = (daysOf.get(p.id) ?? []).map((d) => ({
      date: d.date,
      slots: d.slots,
      busySlots: d.busySlots,
    }));
    if (
      free.length === 0 &&
      busySlots.length === 0 &&
      busyDates.length === 0 &&
      !days.some((d) => d.slots.length || d.busySlots.length)
    ) {
      continue;
    }
    const a = { timezone: p.timezone, slots: free, busySlots, busyDates, days };
    const strict = availabilityFit(occ, a).fit;
    if (strict === 'full') out.set(p.id, 'yes');
    else if (strict === 'partial') out.set(p.id, 'part');
    else {
      const open = availabilityFit(occ, a, [], { includeUnmarked: true }).fit;
      out.set(p.id, open === 'none' ? 'no' : 'unknown');
    }
  }
  return out;
}
