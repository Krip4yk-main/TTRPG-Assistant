import { and, asc, eq, gt, gte, inArray, isNotNull, lte, min, or, sql } from 'drizzle-orm';
import { AUTO_SETTLE_MS, isSeriesKind, isTourPassed, parseTour } from '@nri/shared';
import type { Db } from '../db/client.js';
import {
  authIdentities,
  availabilityDays,
  availabilitySlots,
  calendarImports,
  gameMembers,
  pollVotes,
  userDiceStats,
  gameSessions,
  games,
  sessionAttendance,
  sessionRsvp,
  testerReports,
  users,
} from '../db/schema/index.js';
import {
  countedSessions,
  type CalendarFact,
  type DiceFact,
  type KeptWordFact,
  type Qualified,
  type SessionFact,
  type UserFacts,
} from './rules.js';

const DAY = 86_400_000;
/** Акаунт рахується серед «різних людей» лише старшим за стільки. */
export const QUALIFY_AGE_MS = 7 * DAY;

/**
 * Сесія без жодної позначки присутності, закрита пізніше, ніж за стільки після кінця, не
 * зараховується: так закривають покинуті ігри, у які могли й не зіграти.
 */
const UNMARKED_CLOSE_MS = 14 * DAY;

export interface FactsBatch {
  facts: Map<number, UserFacts>;
  qualified: Qualified;
}

interface GameSessionRow {
  id: number;
  gameId: number;
  startsAt: Date;
  /** Справжній кінець: запланований або раніший, якщо майстер завершив раніше. */
  endsAt: Date;
  hasSummary: boolean;
  /** Відмітила автоматика (План 80), а не майстер. */
  autoDone: boolean;
  doneAt: Date;
  plannedEnd: Date;
}

/** Ігри, у яких ці люди ведуть чи колись були учасниками. */
async function gameIdsOf(db: Db, userIds: readonly number[]): Promise<number[]> {
  const [led, joined] = await Promise.all([
    db
      .select({ id: games.id })
      .from(games)
      .where(inArray(games.gmUserId, [...userIds])),
    db
      .selectDistinct({ id: gameMembers.gameId })
      .from(gameMembers)
      .where(inArray(gameMembers.userId, [...userIds])),
  ]);
  return [...new Set([...led, ...joined].map((r) => r.id))];
}

/** Сесії, де людина була (гравцем чи майстром), за тим самим правилом присутності. */
export async function sessionsOfUser(db: Db, userId: number, now: Date, onlyGame?: number) {
  const all = await gameIdsOf(db, [userId]);
  const gameIds = onlyGame === undefined ? all : all.filter((g) => g === onlyGame);
  if (gameIds.length === 0) return [];
  const data = await loadSessions(db, gameIds, now);
  return (
    data.sessions
      .map((s) => ({ ...s, game: data.games.get(s.gameId)! }))
      // Майстер без жодного гравця за столом нічого не провів.
      .filter((s) => (s.game.gmId === userId ? s.players.length > 0 : s.players.includes(userId)))
  );
}

/** Проведені сесії ігор із присутніми гравцями (фіксована кількість запитів). */
/**
 * `settled` — лише те, за що нараховують ачівки: сесія автоматики без підтвердження майстра чекає
 * `AUTO_SETTLE_MS` (План 80), а додана вручну як минула (План 81) не рахується ніколи.
 */
async function loadSessions(db: Db, gameIds: readonly number[], now: Date, settled = false) {
  const [gameRows, sessions, members] = await Promise.all([
    db
      .select({
        id: games.id,
        gmId: games.gmUserId,
        kind: games.kind,
        format: games.format,
        status: games.status,
        finishedAt: games.finishedAt,
        systemId: games.systemId,
        systemOther: games.systemOther,
      })
      .from(games)
      .where(inArray(games.id, [...gameIds])),
    db
      .select({
        id: gameSessions.id,
        gameId: gameSessions.gameId,
        startsAt: gameSessions.startsAt,
        durationMinutes: gameSessions.durationMinutes,
        doneAt: gameSessions.doneAt,
        autoDone: gameSessions.autoDone,
        hasSummary: sql<number>`(${gameSessions.summary} is not null and ${gameSessions.summary} <> '')`,
      })
      .from(gameSessions)
      .where(
        and(
          inArray(gameSessions.gameId, [...gameIds]),
          eq(gameSessions.status, 'done'),
          lte(gameSessions.startsAt, now),
          settled ? eq(gameSessions.historyOnly, false) : undefined,
          settled
            ? or(
                eq(gameSessions.autoDone, false),
                lte(gameSessions.doneAt, new Date(now.getTime() - AUTO_SETTLE_MS)),
              )
            : undefined,
        ),
      )
      .orderBy(asc(gameSessions.startsAt), asc(gameSessions.id)),
    db
      .select({
        gameId: gameMembers.gameId,
        userId: gameMembers.userId,
        joinedAt: gameMembers.joinedAt,
        leftAt: gameMembers.leftAt,
      })
      .from(gameMembers)
      .where(inArray(gameMembers.gameId, [...gameIds])),
  ]);
  const rows: GameSessionRow[] = sessions
    .map((s) => {
      const plannedEnd = new Date(s.startsAt.getTime() + s.durationMinutes * 60_000);
      const doneAt = s.doneAt ?? plannedEnd;
      return {
        id: s.id,
        gameId: s.gameId,
        startsAt: s.startsAt,
        endsAt: doneAt < plannedEnd ? doneAt : plannedEnd,
        hasSummary: Boolean(Number(s.hasSummary)),
        autoDone: s.autoDone,
        doneAt,
        plannedEnd,
      };
    })
    // Завершена ще до початку (гру закрили раніше, ніж зіграли) — не проведена.
    .filter((s) => s.doneAt >= s.startsAt && s.endsAt <= now);
  const ids = rows.map((s) => s.id);
  const [attendance, rsvp] = ids.length
    ? await Promise.all([
        db.select().from(sessionAttendance).where(inArray(sessionAttendance.sessionId, ids)),
        db
          .select({
            sessionId: sessionRsvp.sessionId,
            userId: sessionRsvp.userId,
            status: sessionRsvp.status,
          })
          .from(sessionRsvp)
          .where(inArray(sessionRsvp.sessionId, ids)),
      ])
    : [[], []];
  const key = (s: number, u: number) => `${s}:${u}`;
  const marked = new Map(attendance.map((a) => [key(a.sessionId, a.userId), a.present]));
  const withMarks = new Set(attendance.map((a) => a.sessionId));
  const answers = new Map(rsvp.map((r) => [key(r.sessionId, r.userId), r.status]));
  const membersOf = new Map<number, typeof members>();
  for (const m of members) membersOf.set(m.gameId, [...(membersOf.get(m.gameId) ?? []), m]);

  const played = rows.filter(
    (s) => withMarks.has(s.id) || s.doneAt.getTime() - s.plannedEnd.getTime() <= UNMARKED_CLOSE_MS,
  );
  const built = played.map((s) => {
    // За столом: позначені майстром, а без позначки — лише ті, хто був у грі від початку до
    // кінця сесії (повторний вступ — кілька рядків тієї самої людини).
    const atTable = [
      ...new Set(
        (membersOf.get(s.gameId) ?? [])
          .filter(
            (m) =>
              marked.has(key(s.id, m.userId)) ||
              (m.joinedAt <= s.startsAt && (m.leftAt === null || m.leftAt >= s.endsAt)),
          )
          .map((m) => m.userId),
      ),
    ];
    // Явна позначка сильніша; без неї — «був», якщо не відповідав «не зможу».
    const players = atTable.filter(
      (u) => marked.get(key(s.id, u)) ?? answers.get(key(s.id, u)) !== 'not_going',
    );
    // «Прийшли всі» — лише за явними позначками майстра (мовчання й автоматика — не підтвердження).
    const allPresent =
      !s.autoDone && atTable.length > 0 && atTable.every((u) => marked.get(key(s.id, u)) === true);
    return { ...s, players, allPresent };
  });
  return {
    games: new Map(gameRows.map((g) => [g.id, g])),
    sessions: built,
    membersOf,
    marked,
    answers,
    key,
  };
}

/**
 * Факти людей пачкою: кількість запитів не залежить від кількості людей і сесій. `qualified`
 * охоплює всіх, хто трапляється поруч (майстри й гравці їхніх ігор).
 */
export async function loadFacts(
  db: Db,
  userIds: readonly number[],
  now: Date,
): Promise<FactsBatch> {
  const ids = [...new Set(userIds)];
  if (ids.length === 0) return { facts: new Map(), qualified: () => false };
  const gameIds = await gameIdsOf(db, ids);
  const data = gameIds.length ? await loadSessions(db, gameIds, now, true) : null;

  const around = new Set(ids);
  for (const g of data?.games.values() ?? []) around.add(g.gmId);
  for (const s of data?.sessions ?? []) for (const u of s.players) around.add(u);
  const [people, identities, tester] = await Promise.all([
    db
      .select({
        id: users.id,
        timezone: users.timezone,
        createdAt: users.createdAt,
        status: users.status,
        isBanned: users.isBanned,
        tour: users.tour,
      })
      .from(users)
      .where(inArray(users.id, [...around])),
    db
      .selectDistinct({ userId: authIdentities.userId })
      .from(authIdentities)
      .where(inArray(authIdentities.userId, [...around])),
    db
      .select({ userId: testerReports.reporterId, at: min(testerReports.processedAt) })
      .from(testerReports)
      .where(
        and(
          inArray(testerReports.reporterId, ids),
          eq(testerReports.status, 'processed'),
          isNotNull(testerReports.processedAt),
        ),
      )
      .groupBy(testerReports.reporterId),
  ]);
  const byId = new Map(people.map((p) => [p.id, p]));
  const linked = new Set(identities.map((i) => i.userId));
  const qualified: Qualified = (id, at) => {
    const p = byId.get(id);
    return (
      p !== undefined &&
      p.status === 'active' &&
      !p.isBanned &&
      linked.has(id) &&
      at.getTime() - p.createdAt.getTime() >= QUALIFY_AGE_MS
    );
  };
  const testerAt = new Map(tester.map((t) => [t.userId, t.at]));
  const { dice, calendar } = await loadDiceAndCalendar(db, ids, now);
  const newcomers = data ? await loadNewcomers(db, ids, data, now) : new Map<number, number[]>();

  const facts = new Map<number, UserFacts>();
  for (const id of ids) {
    const p = byId.get(id);
    if (!p) continue;
    const sessions: SessionFact[] = [];
    const keptWord: KeptWordFact[] = [];
    for (const s of data?.sessions ?? []) {
      const g = data!.games.get(s.gameId)!;
      const isGm = g.gmId === id;
      const answered = data!.answers.get(data!.key(s.id, id));
      const mark = data!.marked.get(data!.key(s.id, id));
      if (!isGm && answered === 'going' && mark !== undefined) {
        keptWord.push({
          sessionId: s.id,
          startsAt: s.startsAt,
          endsAt: s.endsAt,
          present: mark,
        });
      }
      if (!isGm && !s.players.includes(id)) continue;
      // У кампанії до кінця: учасник у мить завершення, навіть якщо вийшов пізніше.
      const ended = g.finishedAt;
      const stayed =
        isGm ||
        (data!.membersOf.get(s.gameId) ?? []).some(
          (m) =>
            m.userId === id &&
            ended !== null &&
            m.joinedAt <= ended &&
            (m.leftAt === null || m.leftAt >= ended),
        );
      sessions.push({
        sessionId: s.id,
        startsAt: s.startsAt,
        endsAt: s.endsAt,
        gameId: s.gameId,
        role: isGm ? 'gm' : 'player',
        gmId: g.gmId,
        system: g.systemId !== null ? `#${g.systemId}` : (g.systemOther ?? '').trim().toLowerCase(),
        format: g.format,
        isCampaign: isSeriesKind(g.kind),
        campaignEndedAt:
          isSeriesKind(g.kind) && g.status === 'finished' && stayed ? g.finishedAt : null,
        players: s.players,
        allPresent: s.allPresent,
        hasSummary: s.hasSummary,
      });
    }
    facts.set(id, {
      timezone: p.timezone,
      registeredAt: p.createdAt,
      sessions,
      keptWord,
      testerAt: testerAt.get(id) ?? null,
      tourAt: tourPassedAt(p.tour, now),
      newcomers,
      dice: dice.get(id) ?? null,
      calendar: calendar.get(id),
    });
  }
  return { facts, qualified };
}

/** Тиждень (з понеділка) дати `YYYY-MM-DD`: номер від епохи. */
const weekOf = (iso: string) => Math.floor((Date.parse(`${iso}T00:00:00Z`) / DAY + 3) / 7);

/** Кубики й календар людей (План 55). */
async function loadDiceAndCalendar(db: Db, ids: readonly number[], now: Date) {
  const today = now.toISOString().slice(0, 10);
  const [diceRows, minutes, days, imports, votes] = await Promise.all([
    db
      .select()
      .from(userDiceStats)
      .where(inArray(userDiceStats.userId, [...ids])),
    db
      .select({
        userId: availabilitySlots.userId,
        m: sql<string>`SUM(${availabilitySlots.endMin} - ${availabilitySlots.startMin})`,
      })
      .from(availabilitySlots)
      .where(inArray(availabilitySlots.userId, [...ids]))
      .groupBy(availabilitySlots.userId),
    db
      .select({ userId: availabilityDays.userId, date: availabilityDays.date })
      .from(availabilityDays)
      .where(and(inArray(availabilityDays.userId, [...ids]), gt(availabilityDays.date, today))),
    db
      .select({ userId: calendarImports.userId, at: min(calendarImports.createdAt) })
      .from(calendarImports)
      .where(inArray(calendarImports.userId, [...ids]))
      .groupBy(calendarImports.userId),
    db
      .select({ userId: pollVotes.userId, at: min(pollVotes.updatedAt) })
      .from(pollVotes)
      .where(inArray(pollVotes.userId, [...ids]))
      .groupBy(pollVotes.userId, pollVotes.pollId),
  ]);
  const dice = new Map<number, DiceFact>(diceRows.map(({ userId, ...d }) => [userId, d]));
  const calendar = new Map<number, CalendarFact>();
  const of = (id: number) => {
    let c = calendar.get(id);
    if (!c) {
      c = { templateMinutes: 0, aheadWeeks: 0, importAt: null, pollVotes: [] };
      calendar.set(id, c);
    }
    return c;
  };
  for (const r of minutes) of(r.userId).templateMinutes = Number(r.m) || 0;
  const weeks = new Map<number, Set<number>>();
  for (const r of days) {
    const set = weeks.get(r.userId) ?? new Set<number>();
    set.add(weekOf(String(r.date)));
    weeks.set(r.userId, set);
  }
  for (const [id, set] of weeks) of(id).aheadWeeks = set.size;
  for (const r of imports) if (r.at) of(r.userId).importAt = r.at;
  const byUser = new Map<number, Date[]>();
  for (const r of votes) if (r.at) byUser.set(r.userId, [...(byUser.get(r.userId) ?? []), r.at]);
  for (const [id, list] of byUser)
    of(id).pollVotes = list.sort((a, b) => a.getTime() - b.getTime());
  return { dice, calendar };
}

/** Коли пройдено навчання; давнє (без часу) — зараз. */
function tourPassedAt(raw: unknown, now: Date): Date | null {
  const tour = parseTour(raw);
  if (!isTourPassed(tour)) return null;
  return tour?.finishedAt ? new Date(tour.finishedAt) : now;
}

type Loaded = NonNullable<Awaited<ReturnType<typeof loadSessions>>>;

/**
 * Сесія (цих майстрів) → гравці, чия найперша зарахована сесія взагалі — саме вона. Для цього
 * потрібні всі сесії цих гравців, а не лише в цих майстрів.
 */
async function loadNewcomers(
  db: Db,
  gmIds: readonly number[],
  own: Loaded,
  now: Date,
): Promise<Map<number, number[]>> {
  const gms = new Set(gmIds);
  const players = new Set<number>();
  for (const s of own.sessions) {
    if (gms.has(own.games.get(s.gameId)!.gmId)) for (const u of s.players) players.add(u);
  }
  const out = new Map<number, number[]>();
  if (players.size === 0) return out;
  const all = await loadSessions(db, await gameIdsOf(db, [...players]), now, true);
  const tz = new Map(
    (
      await db
        .select({ id: users.id, timezone: users.timezone })
        .from(users)
        .where(inArray(users.id, [...players]))
    ).map((u) => [u.id, u.timezone]),
  );
  for (const u of players) {
    const mine = all.sessions
      .filter((s) => s.players.includes(u) || all.games.get(s.gameId)!.gmId === u)
      .map((s) => ({ ...s, sessionId: s.id }) as unknown as SessionFact);
    const first = countedSessions({ sessions: mine, timezone: tz.get(u) ?? 'UTC' })[0];
    // Перша сесія, яку людина вела сама, нікого новачком не робить.
    if (first?.players.includes(u)) {
      out.set(first.sessionId, [...(out.get(first.sessionId) ?? []), u]);
    }
  }
  return out;
}

/**
 * Люди, зачеплені змінами з `since`: учасники й майстри ігор зі зміненими сесіями, завершених
 * ігор, автори опрацьованих відгуків.
 */
export async function touchedUsers(db: Db, since: Date): Promise<number[]> {
  const [bySession, byGame, reporters] = await Promise.all([
    db
      .selectDistinct({ id: games.id, gmId: games.gmUserId })
      .from(gameSessions)
      .innerJoin(games, eq(games.id, gameSessions.gameId))
      .where(and(eq(gameSessions.status, 'done'), gte(gameSessions.updatedAt, since))),
    db
      .select({ id: games.id, gmId: games.gmUserId })
      .from(games)
      .where(gte(games.finishedAt, since)),
    db
      .selectDistinct({ id: testerReports.reporterId })
      .from(testerReports)
      .where(gte(testerReports.processedAt, since)),
  ]);
  const gameRows = [...bySession, ...byGame];
  const members = gameRows.length
    ? await db
        .selectDistinct({ id: gameMembers.userId })
        .from(gameMembers)
        .where(
          inArray(
            gameMembers.gameId,
            gameRows.map((g) => g.id),
          ),
        )
    : [];
  return [
    ...new Set([
      ...gameRows.map((g) => g.gmId),
      ...members.map((m) => m.id),
      ...reporters.map((r) => r.id).filter((x): x is number => x !== null),
    ]),
  ];
}
