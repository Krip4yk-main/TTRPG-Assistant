import { and, desc, eq, inArray, isNull } from 'drizzle-orm';
import {
  shownAchievements,
  summaryExcerpt,
  toZoned,
  type ChronicleDto,
  type ChronicleSessionDto,
  type GameGmDto,
  type YearRecapDto,
} from '@nri/shared';
import { sessionsOfUser } from '../achievements/facts.js';
import type { AppDeps } from '../app.js';
import {
  gameMembers,
  games,
  gameSessions,
  gameSystems,
  userAchievements,
  users,
} from '../db/schema/index.js';
import { AppError } from '../http/errors.js';

type Deps = Pick<AppDeps, 'db'>;
type Visited = Awaited<ReturnType<typeof sessionsOfUser>>[number];

const yearOf = (at: Date, tz: string) => toZoned(at, tz).year;

async function timezoneOf(deps: Deps, userId: number): Promise<string> {
  const [u] = await deps.db.select({ tz: users.timezone }).from(users).where(eq(users.id, userId));
  if (!u) throw new AppError(404, 'NOT_FOUND');
  return u.tz;
}

const minutesOf = (s: Pick<Visited, 'startsAt' | 'endsAt'>) =>
  Math.round((s.endsAt.getTime() - s.startsAt.getTime()) / 60_000);

/** Літопис людини: роки, підсумок року й сесії того року. Лише їй самій. */
export async function chronicle(
  deps: Deps,
  userId: number,
  wanted: number | null,
  now = new Date(),
): Promise<ChronicleDto> {
  const [tz, all] = await Promise.all([
    timezoneOf(deps, userId),
    sessionsOfUser(deps.db, userId, now),
  ]);
  const years = [...new Set(all.map((s) => yearOf(s.startsAt, tz)))].sort((a, b) => b - a);
  const year = wanted ?? years[0] ?? null;
  if (year === null) return { years, year, recap: null, sessions: [] };
  const own = all
    .filter((s) => yearOf(s.startsAt, tz) === year)
    .sort((a, b) => b.startsAt.getTime() - a.startsAt.getTime() || b.id - a.id);
  if (own.length === 0) return { years, year, recap: null, sessions: [] };

  const gameIds = [...new Set(own.map((s) => s.gameId))];
  const [gameRows, summaries, membership, earned] = await Promise.all([
    deps.db
      .select({
        id: games.id,
        title: games.title,
        systemId: games.systemId,
        systemName: gameSystems.name,
        systemOther: games.systemOther,
        gmId: games.gmUserId,
        gmPublicId: users.publicId,
        gmNickname: users.nickname,
        gmAvatar: users.avatarUrl,
        gmStatus: users.status,
      })
      .from(games)
      .innerJoin(users, eq(users.id, games.gmUserId))
      .leftJoin(gameSystems, eq(gameSystems.id, games.systemId))
      .where(inArray(games.id, gameIds)),
    deps.db
      .select({ id: gameSessions.id, summary: gameSessions.summary })
      .from(gameSessions)
      .where(
        inArray(
          gameSessions.id,
          own.map((s) => s.id),
        ),
      ),
    deps.db
      .select({ gameId: gameMembers.gameId })
      .from(gameMembers)
      .where(
        and(
          eq(gameMembers.userId, userId),
          isNull(gameMembers.leftAt),
          inArray(gameMembers.gameId, gameIds),
        ),
      ),
    deps.db
      .select({ key: userAchievements.key, at: userAchievements.earnedAt })
      .from(userAchievements)
      .where(and(eq(userAchievements.userId, userId), isNull(userAchievements.revokedAt)))
      .orderBy(desc(userAchievements.earnedAt)),
  ]);
  const game = new Map(gameRows.map((g) => [g.id, g]));
  const summaryOf = new Map(summaries.map((s) => [s.id, s.summary]));
  const member = new Set(membership.map((m) => m.gameId));
  const ofYear = earned.filter((e) => yearOf(e.at, tz) === year);
  // Ачівка — біля сесії, чий кінець її здобув (без долі секунди: у БД — до секунди).
  const sec = (d: Date) => Math.round(d.getTime() / 1000);
  const keysAt = new Map<number, string[]>();
  for (const e of ofYear) keysAt.set(sec(e.at), [...(keysAt.get(sec(e.at)) ?? []), e.key]);

  const sessions = own.map((s): ChronicleSessionDto => {
    const g = game.get(s.gameId)!;
    const isGm = g.gmId === userId;
    const gone = g.gmStatus === 'deleted';
    const gm: GameGmDto | null = isGm
      ? null
      : {
          publicId: g.gmPublicId,
          nickname: gone ? null : g.gmNickname,
          avatarUrl: gone ? null : g.gmAvatar,
        };
    const text = isGm || member.has(s.gameId) ? (summaryOf.get(s.id) ?? '') : '';
    return {
      id: s.id,
      gameId: s.gameId,
      title: g.title,
      startsAt: s.startsAt.toISOString(),
      minutes: minutesOf(s),
      role: isGm ? 'gm' : 'player',
      system: g.systemId !== null && g.systemName ? { id: g.systemId, name: g.systemName } : null,
      systemOther: g.systemOther,
      format: s.game.format,
      gm,
      players: s.players.length,
      summary: text.trim() ? summaryExcerpt(text) : null,
      achievements: shownAchievements(
        (keysAt.get(sec(s.endsAt)) ?? []).map((key) => ({ key })),
      ).map((k) => k.key),
    };
  });
  return {
    years,
    year,
    recap: recapOf(
      year,
      userId,
      tz,
      own,
      sessions,
      ofYear.map((e) => e.key),
    ),
    sessions,
  };
}

const systemKey = (s: ChronicleSessionDto) =>
  s.system ? `#${s.system.id}` : (s.systemOther ?? '').trim().toLowerCase();

function recapOf(
  year: number,
  userId: number,
  tz: string,
  own: readonly Visited[],
  sessions: readonly ChronicleSessionDto[],
  achievements: readonly string[],
): YearRecapDto {
  const months = Array.from({ length: 12 }, () => 0);
  const people = new Set<number>();
  for (const s of own) {
    months[toZoned(s.startsAt, tz).month - 1]! += 1;
    for (const u of [...s.players, s.game.gmId]) if (u !== userId) people.add(u);
  }
  const tally = <K>(key: (s: ChronicleSessionDto) => K) => {
    const m = new Map<K, number>();
    for (const s of sessions) m.set(key(s), (m.get(key(s)) ?? 0) + 1);
    return [...m].sort((a, b) => b[1] - a[1]);
  };
  const top = tally((s) => s.gameId)[0];
  return {
    year,
    played: sessions.filter((s) => s.role === 'player').length,
    led: sessions.filter((s) => s.role === 'gm').length,
    minutes: sessions.reduce((n, s) => n + s.minutes, 0),
    games: new Set(sessions.map((s) => s.gameId)).size,
    people: people.size,
    // Вільна назва системи — без різниці в регістрі й пробілах; показуємо перше написання.
    systems: tally(systemKey)
      .filter(([key]) => key !== '')
      .map(([key, n]) => {
        const s = sessions.find((x) => systemKey(x) === key)!;
        return { name: s.system?.name ?? s.systemOther!.trim(), sessions: n };
      }),
    topGame: top
      ? {
          gameId: top[0],
          title: sessions.find((s) => s.gameId === top[0])!.title,
          sessions: top[1],
        }
      : null,
    months,
    achievements: shownAchievements(achievements.map((key) => ({ key }))).map((k) => k.key),
  };
}
