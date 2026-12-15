import { and, count, eq, inArray, ne } from 'drizzle-orm';
import {
  isSeriesKind,
  PAST_SESSIONS_MAX,
  pastSessionInputSchema,
  sessionRecordInputSchema,
  type SessionDto,
  type SessionPeopleDto,
  type SessionRecordInput,
} from '@nri/shared';
import type { AppDeps } from '../app.js';
import { retryDeadlock } from '../db/errors.js';
import type { Tx } from '../applications/applications.rules.js';
import {
  gameMembers,
  games,
  gameSessions,
  sessionAttendance,
  sessionRsvp,
  users,
} from '../db/schema/index.js';
import { loadOwned } from '../games/games.service.js';
import { AppError } from '../http/errors.js';
import { sessionsChanged } from '../realtime/game-rooms.js';
import { markOwnChange } from '../views/views.service.js';
import { withKeptRatings } from './rating-kept.js';
import { loadForGm, reload } from './sessions.service.js';

/**
 * Історія сесій без жорстких прив'язок (План 81, рішення власника): майстер будь-коли виправляє
 * проведену сесію — коли була, скільки тривала, хто був — і додає минулі, зіграні поза сайтом. Учасників
 * це не сповіщає.
 */

type Exec = AppDeps['db'] | Tx;

interface Person {
  userId: number;
  publicId: string;
  nickname: string | null;
  left: boolean;
  spans: { joinedAt: Date; leftAt: Date | null }[];
}

/** Чи була людина в грі всю сесію — те саме правило, що в `achievements/facts.ts`. */
const inGameAt = (p: Person, startsAt: Date, minutes: number): boolean => {
  const end = new Date(startsAt.getTime() + minutes * 60_000);
  return p.spans.some((m) => m.joinedAt <= startsAt && (m.leftAt === null || m.leftAt >= end));
};
const publicPart = ({ publicId, nickname, left }: Person) => ({ publicId, nickname, left });

/** Усі, хто є чи був у грі (без видалених акаунтів); `left` — тепер не в грі. */
async function peopleOf(q: Exec, gameId: number) {
  const rows = await q
    .select({
      userId: gameMembers.userId,
      publicId: users.publicId,
      nickname: users.nickname,
      joinedAt: gameMembers.joinedAt,
      leftAt: gameMembers.leftAt,
    })
    .from(gameMembers)
    .innerJoin(users, eq(users.id, gameMembers.userId))
    .where(and(eq(gameMembers.gameId, gameId), ne(users.status, 'deleted')))
    .orderBy(gameMembers.joinedAt, gameMembers.id);
  // Повторний вступ — кілька рядків тієї самої людини: у грі, якщо хоч один чинний.
  const out = new Map<number, Person>();
  for (const { joinedAt, leftAt, ...r } of rows) {
    const p = out.get(r.userId) ?? { ...r, left: true, spans: [] };
    p.spans.push({ joinedAt, leftAt });
    if (leftAt === null) p.left = false;
    out.set(r.userId, p);
  }
  return [...out.values()];
}

/** Кого можна відмітити й хто відмічений (`sessionId`) чи пропонується (нова сесія). */
export async function sessionPeople(
  deps: AppDeps,
  userId: number,
  gameId: number,
  sessionId: number | null,
): Promise<SessionPeopleDto> {
  const { db } = deps;
  await loadOwned(deps, userId, gameId);
  const people = await peopleOf(db, gameId);
  if (sessionId === null) {
    return { people: people.map((p) => ({ ...publicPart(p), present: !p.left })) };
  }
  const [session] = await db
    .select({ startsAt: gameSessions.startsAt, durationMinutes: gameSessions.durationMinutes })
    .from(gameSessions)
    .where(and(eq(gameSessions.id, sessionId), eq(gameSessions.gameId, gameId)));
  if (!session) throw new AppError(404, 'NOT_FOUND');
  const [marks, rsvp] = await Promise.all([
    db.select().from(sessionAttendance).where(eq(sessionAttendance.sessionId, sessionId)),
    db.select().from(sessionRsvp).where(eq(sessionRsvp.sessionId, sessionId)),
  ]);
  const present = new Map(marks.map((m) => [m.userId, m.present]));
  const declined = new Set(rsvp.filter((r) => r.status === 'not_going').map((r) => r.userId));
  return {
    people: people.map((p) => ({
      ...publicPart(p),
      // Без жодних позначок (ваншот, завершений кнопкою) були всі, хто тоді був у грі, крім тих,
      // хто відмовився.
      present: marks.length
        ? present.get(p.userId) === true
        : inGameAt(p, session.startsAt, session.durationMinutes) && !declined.has(p.userId),
    })),
  };
}

/**
 * Присутність із тіла запиту; незнайома людина → 400. `ids` — усі з тіла, `rows` — що записати:
 * «не був» — лише тому, хто тоді був у грі: інакше «прийшли всі» псували б ті, хто давно вийшов чи
 * вступив пізніше.
 */
async function attendanceRows(
  tx: Tx,
  gameId: number,
  input: SessionRecordInput,
): Promise<{ ids: number[]; rows: { userId: number; present: boolean }[] }> {
  const byPublicId = new Map((await peopleOf(tx, gameId)).map((p) => [p.publicId, p]));
  const startsAt = new Date(input.startsAt);
  const ids: number[] = [];
  const rows: { userId: number; present: boolean }[] = [];
  for (const a of input.attendance) {
    const p = byPublicId.get(a.publicId);
    if (!p) throw new AppError(400, 'VALIDATION', { reason: 'UNKNOWN_MEMBER' });
    ids.push(p.userId);
    if (a.present || inGameAt(p, startsAt, input.durationMinutes)) {
      rows.push({ userId: p.userId, present: a.present });
    }
  }
  return { ids, rows };
}

/** Кінець сесії, але не пізніше за «зараз» (сесія могла ще тривати). */
const endOf = (startsAt: Date, minutes: number, now: Date): Date =>
  new Date(Math.min(now.getTime(), startsAt.getTime() + minutes * 60_000));

/** `PUT /api/sessions/:id/record`: виправити проведену сесію; правка майстра підтверджує автоматику. */
export async function updateSessionRecord(
  deps: AppDeps,
  userId: number,
  sessionId: number,
  body: unknown,
): Promise<SessionDto> {
  const input = sessionRecordInputSchema.parse(body);
  const startsAt = new Date(input.startsAt);
  const now = new Date();
  if (startsAt > now) throw new AppError(422, 'SESSION_NOT_PAST');
  const g = await loadForGm(deps, userId, sessionId);
  await retryDeadlock(() =>
    deps.db.transaction(async (tx) => {
      await tx.select({ id: games.id }).from(games).where(eq(games.id, g.id)).for('share');
      const [session] = await tx
        .select()
        .from(gameSessions)
        .where(eq(gameSessions.id, sessionId))
        .for('update');
      if (!session) throw new AppError(404, 'NOT_FOUND');
      if (session.status !== 'done') throw new AppError(409, 'SESSION_INVALID_STATE');
      const { ids, rows: marked } = await attendanceRows(tx, g.id, input);
      // Зняти «був» можна, але право на оцінку сесії лишається.
      const rows = await withKeptRatings(tx, session, ids, marked);
      // Позначки тих, кого в списку немає (видалений акаунт), лишаються.
      if (ids.length) {
        await tx
          .delete(sessionAttendance)
          .where(
            and(eq(sessionAttendance.sessionId, sessionId), inArray(sessionAttendance.userId, ids)),
          );
      }
      if (rows.length) {
        await tx.insert(sessionAttendance).values(rows.map((r) => ({ ...r, sessionId })));
      }
      await tx
        .update(gameSessions)
        .set({
          startsAt,
          durationMinutes: input.durationMinutes,
          autoDone: false,
          startWindowMinutes: null,
          // Від «проведено» лічиться строк оцінок і «живість» гри — нова дата їх не зсуває. У
          // доданих вручну (без оцінок) це просто кінець сесії.
          doneAt: session.historyOnly
            ? endOf(startsAt, input.durationMinutes, now)
            : (session.doneAt ?? endOf(session.startsAt, session.durationMinutes, now)),
        })
        .where(eq(gameSessions.id, sessionId));
    }),
  );
  await markOwnChange(deps, userId, 'session', [sessionId]);
  sessionsChanged(deps, g.id);
  return reload(deps, userId, sessionId);
}

/**
 * `POST /api/games/:id/past-sessions`: минула сесія модуля чи кампанії, зіграна поза сайтом. Лише
 * історія (`history_only`): у літописі є, а оцінок і ачівок за неї немає — інакше їх можна було б
 * накрутити вигаданими сесіями. У ваншота сесія одна — її виправляють, а не додають.
 */
export async function addPastSession(
  deps: AppDeps,
  userId: number,
  gameId: number,
  body: unknown,
): Promise<SessionDto> {
  const input = pastSessionInputSchema.parse(body);
  const startsAt = new Date(input.startsAt);
  const now = new Date();
  if (startsAt > now) throw new AppError(422, 'SESSION_NOT_PAST');
  await loadOwned(deps, userId, gameId);
  const sessionId = await retryDeadlock(() =>
    deps.db.transaction(async (tx) => {
      const [game] = await tx.select().from(games).where(eq(games.id, gameId)).for('update');
      if (!game) throw new AppError(404, 'NOT_FOUND');
      if (!isSeriesKind(game.kind) || game.status === 'draft' || game.status === 'cancelled') {
        throw new AppError(409, 'GAME_INVALID_TRANSITION');
      }
      const [n] = await tx
        .select({ n: count() })
        .from(gameSessions)
        .where(and(eq(gameSessions.gameId, gameId), eq(gameSessions.historyOnly, true)));
      if ((n?.n ?? 0) >= PAST_SESSIONS_MAX) {
        throw new AppError(400, 'VALIDATION', { reason: 'TOO_MANY_PAST_SESSIONS' });
      }
      const { rows } = await attendanceRows(tx, gameId, input);
      const [res] = await tx
        .insert(gameSessions)
        .values({
          gameId,
          startsAt,
          durationMinutes: input.durationMinutes,
          origin: 'manual',
          status: 'done',
          historyOnly: true,
          summary: input.summary,
          doneAt: endOf(startsAt, input.durationMinutes, now),
        })
        .$returningId();
      if (rows.length) {
        await tx.insert(sessionAttendance).values(rows.map((r) => ({ ...r, sessionId: res!.id })));
      }
      return res!.id;
    }),
  );
  await markOwnChange(deps, userId, 'session', [sessionId]);
  sessionsChanged(deps, gameId);
  return reload(deps, userId, sessionId);
}
