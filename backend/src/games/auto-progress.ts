import { and, asc, count, desc, eq, gte, inArray, isNotNull, isNull, lte, ne } from 'drizzle-orm';
import {
  AUTO_FINISH_DELAY_MS,
  AUTO_PROGRESS_LATE_MS,
  AUTO_UNATTENDED_MAX,
  isSeriesKind,
  type NotificationParams,
  type NotificationType,
} from '@nri/shared';
import type { AppDeps } from '../app.js';
import type { Tx } from '../applications/applications.rules.js';
import type { Db } from '../db/client.js';
import { isTransientDbError } from '../db/errors.js';
import {
  gameMembers,
  games,
  gameSessions,
  sessionAttendance,
  sessionRsvp,
  users,
} from '../db/schema/index.js';
import { logEvent } from '../events/events.service.js';
import { AppError } from '../http/errors.js';
import { logger } from '../lib/logger.js';
import {
  createNotification,
  emitNotificationsNew,
  type NotificationRow,
} from '../notifications/notifications.service.js';
import { sessionsChanged } from '../realtime/game-rooms.js';
import { materializeSessions } from '../sessions/materialize.js';
import { keepUpdatedAt } from './dead-games/rules.js';
import { applyTransition } from './games.service.js';

export const AUTO_PROGRESS_JOB = 'games.auto_progress';
export const AUTO_PROGRESS_EVERY_MS = 5 * 60_000;

/** Гравець, прийнятий не пізніше ніж за стільки після початку, ще встиг на сесію. */
const LATE_JOIN_MS = 30 * 60_000;

type GameRow = typeof games.$inferSelect;
type SessionRow = typeof gameSessions.$inferSelect;
type Exec = Db | Tx;

/** Дані змінились між вибіркою й транзакцією (майстер устиг сам) — нічого не робимо. */
class Skip extends Error {}

/** Заплановане завершення разом із запасом: гра могла затягнутись. */
const finishAt = (s: Pick<SessionRow, 'startsAt' | 'durationMinutes'>): Date =>
  new Date(s.startsAt.getTime() + s.durationMinutes * 60_000 + AUTO_FINISH_DELAY_MS);

/** Сесія, яку автоматика може вести: запланована, з точним часом, що вже настав. */
const dueSession = (game: GameRow, now: Date) =>
  and(
    eq(gameSessions.gameId, game.id),
    eq(gameSessions.status, 'scheduled'),
    isNull(gameSessions.startWindowMinutes),
    lte(gameSessions.startsAt, now),
  );

/**
 * Хто міг бути на сесії — активні учасники, що вступили до її початку (з запасом `LATE_JOIN_MS`: майстер
 * приймає останнього гравця вже за столом), — і чи прийшли: усі, крім тих, хто відповів «Не зможу».
 * Прийнятий згодом на минулу сесію не потрапляє. `going` — хтось прямо сказав «Буду».
 */
async function attendanceOf(q: Exec, gameId: number, session: Pick<SessionRow, 'id' | 'startsAt'>) {
  const sessionId = session.id;
  const members = await q
    .select({ userId: gameMembers.userId, rsvp: sessionRsvp.status })
    .from(gameMembers)
    .leftJoin(
      sessionRsvp,
      and(eq(sessionRsvp.userId, gameMembers.userId), eq(sessionRsvp.sessionId, sessionId)),
    )
    .where(
      and(
        eq(gameMembers.gameId, gameId),
        isNull(gameMembers.leftAt),
        lte(gameMembers.joinedAt, new Date(session.startsAt.getTime() + LATE_JOIN_MS)),
      ),
    );
  const rows = members.map((m) => ({ userId: m.userId, present: m.rsvp !== 'not_going' }));
  return {
    rows,
    present: rows.some((r) => r.present),
    going: members.some((m) => m.rsvp === 'going'),
  };
}

/** Активні учасники гри зараз (для вільних місць). */
async function activeMembers(q: Exec, gameId: number): Promise<number> {
  const [r] = await q
    .select({ n: count() })
    .from(gameMembers)
    .where(and(eq(gameMembers.gameId, gameId), isNull(gameMembers.leftAt)));
  return r?.n ?? 0;
}

/**
 * Серію покинуто: останні `AUTO_UNATTENDED_MAX` проведених сесій відмітила сама автоматика й ніхто з
 * гравців не відповів «Буду» ні на них, ні на цю. Тоді автоматика вимикається (майстер отримує
 * сповіщення й може ввімкнути її знову) — інакше детектор «мертвих» ігор ніколи не побачив би, що
 * тут не грають. Рахуються лише сесії від останнього ввімкнення.
 */
async function abandoned(q: Exec, game: GameRow): Promise<boolean> {
  const last = await q
    .select({ id: gameSessions.id, autoDone: gameSessions.autoDone })
    .from(gameSessions)
    .where(
      and(
        eq(gameSessions.gameId, game.id),
        eq(gameSessions.status, 'done'),
        eq(gameSessions.historyOnly, false),
        gte(gameSessions.startsAt, game.autoProgressSince!),
      ),
    )
    .orderBy(desc(gameSessions.startsAt), desc(gameSessions.id))
    .limit(AUTO_UNATTENDED_MAX);
  if (last.length < AUTO_UNATTENDED_MAX || last.some((s) => !s.autoDone)) return false;
  const [going] = await q
    .select({ id: sessionRsvp.sessionId })
    .from(sessionRsvp)
    .where(
      and(
        inArray(
          sessionRsvp.sessionId,
          last.map((s) => s.id),
        ),
        eq(sessionRsvp.status, 'going'),
      ),
    )
    .limit(1);
  return going === undefined;
}

const notice = (
  deps: AppDeps,
  tx: Tx,
  game: GameRow,
  session: SessionRow,
  type: NotificationType,
  extra: NotificationParams = {},
): Promise<NotificationRow | null> =>
  createNotification(deps, tx, {
    userId: game.gmUserId,
    type,
    category: 'games',
    params: {
      gameId: game.id,
      gameTitle: game.title,
      sessionId: session.id,
      startsAt: session.startsAt.toISOString(),
      ...extra,
    },
    entityType: 'game',
    entityId: game.id,
  });

/** Свіжий рядок сесії під блокуванням; уже не та (перенесено, скасовано, відмічено) — `Skip`. */
async function lockDue(tx: Tx, game: GameRow, sessionId: number, now: Date): Promise<SessionRow> {
  const [session] = await tx
    .select()
    .from(gameSessions)
    .where(and(eq(gameSessions.id, sessionId), dueSession(game, now)))
    .for('update');
  if (!session) throw new Skip();
  return session;
}

/**
 * Початок гри. У серії з вільними місцями набір триває: автоматика не має тихо ховати гру з
 * пошуку, як це робить ручний старт без «показувати й повною».
 */
async function start(deps: AppDeps, game: GameRow, sessionId: number): Promise<NotificationRow[]> {
  const created: NotificationRow[] = [];
  await applyTransition(deps, game.gmUserId, game, 'start', {
    auto: {
      inTx: async (tx, now) => {
        const session = await lockDue(tx, game, sessionId, now);
        const people = await attendanceOf(tx, game.id, session);
        if (!people.present) throw new Skip();
        const recruit =
          isSeriesKind(game.kind) && (await activeMembers(tx, game.id)) < game.maxPlayers;
        if (recruit && !game.showWhenFull) {
          await tx.update(games).set({ showWhenFull: true }).where(eq(games.id, game.id));
        }
        const n = await notice(deps, tx, game, session, 'game.auto_started', { recruit });
        if (n) created.push(n);
      },
    },
  });
  return created;
}

/** Ваншот: сесія проведена, гра завершена. */
async function finishOneshot(
  deps: AppDeps,
  game: GameRow,
  session: SessionRow,
): Promise<NotificationRow[]> {
  const created: NotificationRow[] = [];
  await applyTransition(deps, game.gmUserId, game, 'finish', {
    auto: {
      inTx: async (tx, now, doneIds) => {
        // Рядок уже позначено проведеним у цій самій транзакції — звіряємо час і що сесія одна.
        const [fresh] = await tx
          .select()
          .from(gameSessions)
          .where(eq(gameSessions.id, session.id))
          .for('update');
        if (!fresh || doneIds.length !== 1 || doneIds[0] !== fresh.id || finishAt(fresh) > now) {
          throw new Skip();
        }
        const people = await attendanceOf(tx, game.id, fresh);
        if (!people.present) throw new Skip();
        await tx
          .insert(sessionAttendance)
          .values(people.rows.map((r) => ({ ...r, sessionId: fresh.id })));
        await tx.update(gameSessions).set({ autoDone: true }).where(eq(gameSessions.id, fresh.id));
        const n = await notice(deps, tx, game, fresh, 'game.auto_finished');
        if (n) created.push(n);
      },
    },
  });
  return created;
}

/** Модуль чи кампанія: сесія проведена, гра триває далі. */
async function finishSeriesSession(
  deps: AppDeps,
  game: GameRow,
  sessionId: number,
  now: Date,
): Promise<{ created: NotificationRow[]; done: boolean }> {
  const { db } = deps;
  const done = await db.transaction(async (tx) => {
    // Гра → сесія (як у діях майстра): вимкнену щойно автоматику, паузу чи закриття видно тут.
    const [fresh] = await tx
      .select()
      .from(games)
      .where(
        and(
          eq(games.id, game.id),
          eq(games.status, 'started'),
          isNotNull(games.autoProgressSince),
          isNull(games.deadAt),
        ),
      )
      .for('update');
    if (!fresh) throw new Skip();
    const session = await lockDue(tx, fresh, sessionId, now);
    if (finishAt(session) > now) throw new Skip();
    const people = await attendanceOf(tx, game.id, session);
    if (!people.present) throw new Skip();
    if (!people.going && (await abandoned(tx, fresh))) {
      await tx
        .update(games)
        .set({ autoProgressSince: null, ...keepUpdatedAt })
        .where(eq(games.id, game.id));
      return { people: null, note: await notice(deps, tx, fresh, session, 'game.auto_off') };
    }
    await tx.insert(sessionAttendance).values(people.rows.map((r) => ({ ...r, sessionId })));
    await tx
      .update(gameSessions)
      .set({ status: 'done', doneAt: now, autoDone: true })
      .where(eq(gameSessions.id, sessionId));
    // Як і ручне завершення: адмінське «не чіпати до наступної сесії» виконано.
    if (fresh.deadExemptUntilSession) {
      await tx
        .update(games)
        .set({ deadExemptUntilSession: false, ...keepUpdatedAt })
        .where(eq(games.id, game.id));
    }
    return { people, note: await notice(deps, tx, fresh, session, 'session.auto_done') };
  });
  const created = done.note ? [done.note] : [];
  const { people } = done;
  if (!people) return { created, done: false };
  const ids = (present: boolean) =>
    people.rows.filter((r) => r.present === present).map((r) => r.userId);
  await logEvent(db, {
    type: 'session.done',
    userId: null,
    entityType: 'session',
    entityId: sessionId,
    payload: { gameId: game.id, present: ids(true), absent: ids(false), auto: true },
  });
  await materializeSessions(deps, game.id, now);
  sessionsChanged(deps, game.id);
  return { created, done: true };
}

/**
 * Автопочаток і автозавершення (План 80), раз на `AUTO_PROGRESS_EVERY_MS`. Беруться ігри, що
 * набирають чи йдуть, з увімкненою автоматикою, не «мертві» й з чинним майстром; сесії — з точним
 * часом, що почались після ввімкнення автоматики й не давніше `AUTO_PROGRESS_LATE_MS`. Без жодного
 * гравця, який міг прийти, нічого не відбувається. Ідемпотентно: переходи умовні, тож повтор задачі
 * чи дія майстра водночас не дублюють; збій однієї гри не зупиняє інших.
 */
export async function runAutoProgress(
  deps: AppDeps,
  now: Date,
): Promise<{ started: number[]; finished: number[]; sessions: number[] }> {
  const { db } = deps;
  const out = {
    started: [] as number[],
    finished: [] as number[],
    sessions: [] as number[],
  };
  const due = await db
    .select({ session: gameSessions, game: games })
    .from(gameSessions)
    .innerJoin(games, eq(games.id, gameSessions.gameId))
    .innerJoin(users, eq(users.id, games.gmUserId))
    .where(
      and(
        inArray(games.status, ['recruiting', 'started']),
        isNotNull(games.autoProgressSince),
        isNull(games.deadAt),
        eq(users.status, 'active'),
        eq(users.isBanned, false),
        eq(gameSessions.status, 'scheduled'),
        isNull(gameSessions.startWindowMinutes),
        lte(gameSessions.startsAt, now),
        gte(gameSessions.startsAt, new Date(now.getTime() - AUTO_PROGRESS_LATE_MS)),
        gte(gameSessions.startsAt, games.autoProgressSince),
      ),
    )
    .orderBy(asc(gameSessions.startsAt), asc(gameSessions.id));
  let failure: unknown;
  for (const { session, game: seen } of due) {
    const created: NotificationRow[] = [];
    try {
      // Без гравців — без зайвої транзакції кожні 5 хвилин.
      if (!(await attendanceOf(db, seen.id, session)).present) continue;
      const [game] = await db.select().from(games).where(eq(games.id, seen.id));
      if (!game) continue;
      let current = game;
      if (current.status === 'recruiting') {
        created.push(...(await start(deps, current, session.id)));
        out.started.push(game.id);
        const [after] = await db.select().from(games).where(eq(games.id, game.id));
        if (after) current = after;
      }
      if (current.status !== 'started' || finishAt(session) > now) continue;
      if (current.kind === 'oneshot') {
        // Інша запланована сесія ваншота — щось незвичне: вирішує майстер.
        const [other] = await db
          .select({ id: gameSessions.id })
          .from(gameSessions)
          .where(
            and(
              eq(gameSessions.gameId, game.id),
              eq(gameSessions.status, 'scheduled'),
              ne(gameSessions.id, session.id),
            ),
          )
          .limit(1);
        if (other) continue;
        created.push(...(await finishOneshot(deps, current, session)));
        out.finished.push(game.id);
      } else {
        const r = await finishSeriesSession(deps, current, session.id, now);
        created.push(...r.created);
        if (r.done) out.sessions.push(session.id);
      }
    } catch (err) {
      // Майстер устиг сам (409) або дані змінились — наступний прогін побачить новий стан.
      if (err instanceof Skip || (err instanceof AppError && err.status === 409)) continue;
      logger.error({ err }, `auto progress: game ${seen.id}, session ${session.id} failed`);
      if (isTransientDbError(err)) failure ??= err;
    } finally {
      emitNotificationsNew(deps, created);
    }
  }
  if (failure) throw failure;
  return out;
}
