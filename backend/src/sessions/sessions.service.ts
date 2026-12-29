import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  ne,
  notExists,
  or,
  type SQL,
} from 'drizzle-orm';
import {
  autoFinishTime,
  cancelSessionInputSchema,
  extendSessionInputSchema,
  earlierSessionsCursor,
  earlierSessionsQuerySchema,
  expandOccurrences,
  finishSessionInputSchema,
  isSeriesKind,
  MANUAL_SESSIONS_MAX,
  newSessionInputSchema,
  rescheduleSessionInputSchema,
  sessionSummaryInputSchema,
  summaryExcerpt,
  SESSION_DURATION_MAX,
  SESSIONS_UNFINISHED_MAX,
  type EarlierSessionsDto,
  type SeenState,
  type SessionDto,
  windowEnd,
} from '@nri/shared';
import type { AppDeps } from '../app.js';
import type { Tx } from '../applications/applications.rules.js';
import {
  events,
  gameBans,
  gameMembers,
  games,
  gameSessions,
  sessionAttendance,
  sessionRsvp,
  users,
} from '../db/schema/index.js';
import { logEvent } from '../events/events.service.js';
import { keepUpdatedAt } from '../games/dead-games/rules.js';
import { withKeptRatings } from './rating-kept.js';
import { isHiddenFromNonGm } from '../games/games.visibility.js';
import { assertCanSchedule, canSchedule } from '../members/co-gm.js';
import { AppError } from '../http/errors.js';
import {
  createNotification,
  dropSiteMuted,
  emitNotificationsNew,
  type NotificationRow,
} from '../notifications/notifications.service.js';
import {
  materializeSessions,
  oldUnfinished,
  sessionsCutoff,
  sessionsWindow,
} from './materialize.js';
import { sessionsChanged } from '../realtime/game-rooms.js';
import { markGameSessionsViewed, markOwnChange, seenFor } from '../views/views.service.js';
import { rsvpOf, rsvpViews, type RsvpView } from './rsvp.js';
import { xCardFor } from './x-card.js';
import { clearRsvpDeclines } from '../scheduling/reschedule.service.js';

type GameRow = typeof games.$inferSelect;
type SessionRow = typeof gameSessions.$inferSelect;

const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);

const NO_RSVP: RsvpView = { myRsvp: null, rsvpSummary: null };

export function toSessionDto(
  s: SessionRow,
  seen: SeenState,
  rsvp: RsvpView = NO_RSVP,
  xCard = false,
  isGm = false,
  autoSince: Date | null = null,
): SessionDto {
  // Як у `runAutoProgress`: точний час, сесія після ввімкнення автоматики.
  const auto =
    s.status === 'scheduled' &&
    s.startWindowMinutes === null &&
    autoSince !== null &&
    s.startsAt >= autoSince;
  return {
    id: s.id,
    gameId: s.gameId,
    startsAt: s.startsAt.toISOString(),
    durationMinutes: s.durationMinutes,
    startWindowMinutes: s.startWindowMinutes,
    status: s.status,
    origin: s.origin,
    rescheduled: s.rescheduled,
    cancelReason: s.cancelReason,
    summary: s.summary,
    summarySentAt: iso(s.summarySentAt),
    doneAt: iso(s.doneAt),
    myRsvp: rsvp.myRsvp,
    rsvpSummary: rsvp.rsvpSummary,
    seen,
    xCard,
    ...(isGm && s.status === 'done' && s.autoDone ? { autoDone: true as const } : {}),
    ...(s.historyOnly ? { historyOnly: true as const } : {}),
    ...(auto ? { autoFinishAt: autoFinishTime(s.startsAt, s.durationMinutes).toISOString() } : {}),
  };
}

/** Автоматика гри, якщо вона діє: гра набирає чи йде й не «мертва». */
export const autoSinceOf = (
  g: Pick<GameRow, 'status' | 'autoProgressSince' | 'deadAt'>,
): Date | null =>
  (g.status === 'recruiting' || g.status === 'started') && g.deadAt === null
    ? g.autoProgressSince
    : null;

const isRunning = (g: GameRow): boolean => g.status === 'recruiting' || g.status === 'started';

async function isActiveMember(deps: AppDeps, gameId: number, userId: number): Promise<boolean> {
  const [m] = await deps.db
    .select({ id: gameMembers.id })
    .from(gameMembers)
    .where(
      and(
        eq(gameMembers.gameId, gameId),
        eq(gameMembers.userId, userId),
        isNull(gameMembers.leftAt),
      ),
    );
  return Boolean(m);
}

/** Хто бачить сесії гри: майстер і активні учасники (див. `listGameSessions`). */
async function loadForViewer(deps: AppDeps, userId: number, gameId: number): Promise<GameRow> {
  const [g] = await deps.db.select().from(games).where(eq(games.id, gameId));
  if (!g) throw new AppError(404, 'NOT_FOUND');
  if (g.gmUserId !== userId) {
    if (isHiddenFromNonGm(g)) throw new AppError(404, 'NOT_FOUND');
    if (!(await isActiveMember(deps, gameId, userId))) throw new AppError(403, 'NOT_A_MEMBER');
  }
  return g;
}

/** Коли активний учасник вступив у гру; майстер — `null`. */
async function joinedAtOf(deps: AppDeps, g: GameRow, userId: number): Promise<Date | null> {
  if (g.gmUserId === userId) return null;
  const [m] = await deps.db
    .select({ at: gameMembers.joinedAt })
    .from(gameMembers)
    .where(
      and(eq(gameMembers.gameId, g.id), eq(gameMembers.userId, userId), isNull(gameMembers.leftAt)),
    );
  return m?.at ?? null;
}

/** DTO сесій для глядача, що вже пройшов `loadForViewer`. */
async function viewerDtos(
  deps: AppDeps,
  userId: number,
  g: GameRow,
  rows: SessionRow[],
): Promise<SessionDto[]> {
  const [views, seen, joinedAt] = await Promise.all([
    rsvpViews(
      deps,
      userId,
      g,
      rows.map((r) => r.id),
    ),
    seenFor(deps, userId, 'session', rows),
    joinedAtOf(deps, g, userId),
  ]);
  const xCard = xCardFor(g, userId);
  return rows.map((r) => {
    const state = seen.get(r.id) ?? 'new';
    // Сесія, що була до вступу, для нового учасника не «нова».
    const old = state === 'new' && joinedAt !== null && r.startsAt < joinedAt;
    return toSessionDto(
      r,
      old ? 'seen' : state,
      rsvpOf(views, r.id),
      xCard,
      g.gmUserId === userId,
      autoSinceOf(g),
    );
  });
}

/** Рядок «раніше» за позицію (порядок `starts_at`, `id` за спаданням — стійкий за рівного часу). */
const before = (pos: { startsAt: Date; id: number }): SQL =>
  or(
    lt(gameSessions.startsAt, pos.startsAt),
    and(eq(gameSessions.startsAt, pos.startsAt), lt(gameSessions.id, pos.id)),
  )!;

const NEWEST_FIRST = [desc(gameSessions.startsAt), desc(gameSessions.id)] as const;

/**
 * Раніші сесії — усе, чого немає в `listGameSessions`: проведені й скасовані, старші за вікно
 * списку, та незавершені понад `SESSIONS_UNFINISHED_MAX` найновіших.
 */
async function earlierWhere(deps: AppDeps, gameId: number, now: Date): Promise<SQL> {
  const [lastListed] = await deps.db
    .select({ startsAt: gameSessions.startsAt, id: gameSessions.id })
    .from(gameSessions)
    .where(oldUnfinished(gameId, now))
    .orderBy(...NEWEST_FIRST)
    .limit(1)
    .offset(SESSIONS_UNFINISHED_MAX - 1);
  const closed = ne(gameSessions.status, 'scheduled');
  return and(
    eq(gameSessions.gameId, gameId),
    lt(gameSessions.startsAt, sessionsCutoff(now)),
    lastListed ? or(closed, before(lastListed)) : closed,
  )!;
}

/**
 * Сесії гри — майстру й активним учасникам: минулі 30 діб, усі майбутні й незавершені
 * (`scheduled`) без межі часу (не більше `SESSIONS_UNFINISHED_MAX` найновіших); решта — у
 * `listEarlierSessions`, чи вона є — `hasEarlier`. Перед читанням вікно матеріалізації
 * зсувається до «зараз». Прихована гра для не-майстра → 404, сторонній чи колишній
 * учасник → 403 `NOT_A_MEMBER`.
 */
export async function listGameSessions(
  deps: AppDeps,
  userId: number,
  gameId: number,
): Promise<{ items: SessionDto[]; hasEarlier: boolean }> {
  const g = await loadForViewer(deps, userId, gameId);
  const now = new Date();
  if ((await materializeSessions(deps, gameId, now)) > 0) sessionsChanged(deps, gameId);
  const [unfinished, recent, earlier] = await Promise.all([
    deps.db
      .select()
      .from(gameSessions)
      .where(oldUnfinished(gameId, now))
      .orderBy(...NEWEST_FIRST)
      .limit(SESSIONS_UNFINISHED_MAX),
    deps.db
      .select()
      .from(gameSessions)
      .where(sessionsWindow(gameId, now))
      .orderBy(asc(gameSessions.startsAt), asc(gameSessions.id)),
    earlierWhere(deps, gameId, now).then((where) =>
      deps.db.select({ id: gameSessions.id }).from(gameSessions).where(where).limit(1),
    ),
  ]);
  const rows = [...unfinished.reverse(), ...recent];
  return { items: await viewerDtos(deps, userId, g, rows), hasEarlier: earlier.length > 0 };
}

/** Раніші сесії сторінками, новіші першими; доступ — той самий, що в `listGameSessions`. */
export async function listEarlierSessions(
  deps: AppDeps,
  userId: number,
  gameId: number,
  query: unknown,
): Promise<EarlierSessionsDto> {
  const { cursor, limit } = earlierSessionsQuerySchema.parse(query);
  const g = await loadForViewer(deps, userId, gameId);
  const where = await earlierWhere(deps, gameId, new Date());
  const rows = await deps.db
    .select()
    .from(gameSessions)
    .where(
      cursor ? and(where, before({ startsAt: new Date(cursor.startsAtMs), id: cursor.id })) : where,
    )
    .orderBy(...NEWEST_FIRST)
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    items: await viewerDtos(deps, userId, g, page),
    nextCursor:
      rows.length > limit && last
        ? earlierSessionsCursor({ startsAt: last.startsAt.toISOString(), id: last.id })
        : null,
  };
}

// ---------- дії майстра над сесією ----------

/** Сесія й гра без блокувань — для перевірки доступу до транзакції. */
export async function loadForGm(
  deps: AppDeps,
  userId: number,
  sessionId: number,
  coGm = false,
): Promise<GameRow> {
  const [r] = await deps.db
    .select({ game: games, startsAt: gameSessions.startsAt })
    .from(gameSessions)
    .innerJoin(games, eq(games.id, gameSessions.gameId))
    .where(eq(gameSessions.id, sessionId));
  if (!r) throw new AppError(404, 'NOT_FOUND');
  // Перенесення й скасування — ще й співмайстру (План 70), але лише сесій, що ще не почались:
  // ті, що чекають завершення, — справа майстра.
  if (coGm && r.game.gmUserId !== userId) {
    await assertCanSchedule(deps.db, r.game, userId);
    if (r.startsAt <= new Date()) throw new AppError(403, 'FORBIDDEN');
    return r.game;
  }
  if (r.game.gmUserId !== userId) {
    if (isHiddenFromNonGm(r.game)) throw new AppError(404, 'NOT_FOUND');
    throw new AppError(403, 'FORBIDDEN');
  }
  return r.game;
}

/**
 * Блокування в порядку гра (FOR SHARE) → сесія (FOR UPDATE). Гра має набирати чи йти,
 * сесія — бути `scheduled`. `gameLock: 'update'` — для дій, що змінюють і рядок гри (одразу X:
 * підвищення S → X у двох паралельних транзакціях — взаємоблокування). `startedOnPause` —
 * кампейн може бути й на паузі, якщо сесія (її вікно) почалась не пізніше цього моменту
 * (завершення й уточнення часу в минуле).
 */
async function lockScheduled(
  tx: Tx,
  gameId: number,
  sessionId: number,
  opts: { gameLock?: 'share' | 'update'; startedOnPause?: Date; reviveOneshot?: boolean } = {},
): Promise<{ game: GameRow; session: SessionRow }> {
  const { gameLock = 'share', startedOnPause, reviveOneshot = false } = opts;
  const [game] = await tx.select().from(games).where(eq(games.id, gameId)).for(gameLock);
  if (!game) throw new AppError(404, 'NOT_FOUND');
  const pausedOk = game.status === 'paused' && startedOnPause !== undefined;
  if (!isRunning(game) && !pausedOk) throw new AppError(409, 'GAME_INVALID_TRANSITION');
  const [session] = await tx
    .select()
    .from(gameSessions)
    .where(eq(gameSessions.id, sessionId))
    .for('update');
  if (!session) throw new AppError(404, 'NOT_FOUND');
  if (pausedOk && session.startsAt > startedOnPause) {
    throw new AppError(409, 'GAME_INVALID_TRANSITION');
  }
  // Скасована сесія ваншота (гра ще набирає чи йде) — єдина, яку можна «оживити» перенесенням.
  const revivable = reviveOneshot && game.kind === 'oneshot' && session.status === 'cancelled';
  if (session.status !== 'scheduled' && !revivable) {
    throw new AppError(409, 'SESSION_INVALID_STATE');
  }
  return { game, session };
}

/** Сесія, яку провела автоматика і якої майстер ще не підтвердив, — під тими самими блокуваннями. */
async function lockAutoDone(tx: Tx, gameId: number, sessionId: number): Promise<SessionRow | null> {
  await tx.select({ id: games.id }).from(games).where(eq(games.id, gameId)).for('share');
  const [session] = await tx
    .select()
    .from(gameSessions)
    .where(eq(gameSessions.id, sessionId))
    .for('update');
  return session?.status === 'done' && session.autoDone ? session : null;
}

/** Ваншот почала автоматика, а не майстер (остання подія старту — `auto`). */
async function startedByAutomation(tx: Tx, gameId: number): Promise<boolean> {
  const [ev] = await tx
    .select({ payload: events.payload })
    .from(events)
    .where(
      and(
        eq(events.type, 'game.started'),
        eq(events.entityType, 'game'),
        eq(events.entityId, gameId),
      ),
    )
    .orderBy(desc(events.id))
    .limit(1);
  return (ev?.payload as { auto?: unknown } | null | undefined)?.auto === true;
}

/**
 * Сесія з RSVP-частиною для глядача (`userId`), без перевірки доступу — викликати лише після
 * неї (дії майстра, RSVP учасника).
 */
export async function reload(
  deps: AppDeps,
  userId: number,
  sessionId: number,
): Promise<SessionDto> {
  const [r] = await deps.db
    .select({
      s: gameSessions,
      gmUserId: games.gmUserId,
      safetyTools: games.safetyTools,
      status: games.status,
      autoProgressSince: games.autoProgressSince,
      deadAt: games.deadAt,
    })
    .from(gameSessions)
    .innerJoin(games, eq(games.id, gameSessions.gameId))
    .where(eq(gameSessions.id, sessionId));
  if (!r) throw new AppError(404, 'NOT_FOUND');
  const [views, seen] = await Promise.all([
    rsvpViews(deps, userId, { id: r.s.gameId, gmUserId: r.gmUserId }, [sessionId]),
    seenFor(deps, userId, 'session', [r.s]),
  ]);
  return toSessionDto(
    r.s,
    seen.get(sessionId) ?? 'new',
    rsvpOf(views, sessionId),
    xCardFor(r, userId),
    r.gmUserId === userId,
    autoSinceOf(r),
  );
}

/** Після коміту дії майстра: власна зміна не «оновлення» для нього; пінги учасникам. */
async function afterGmSessionChange(
  deps: AppDeps,
  userId: number,
  gameId: number,
  sessionId: number,
): Promise<void> {
  await markOwnChange(deps, userId, 'session', [sessionId]);
  sessionsChanged(deps, gameId);
}

/**
 * Перенесення: новий час (ціла хвилина, у майбутньому), за бажанням — тривалість і вікно
 * початку (`startWindowMinutes`; без поля — лишається поточне, `null` — точний час). «Уточнити
 * час» сесії з вікном — це перенесення на точний час; він може бути будь-яким усередині вікна,
 * навіть минулим; RSVP при цьому лишаються (учасники погодились на це вікно). Уточнення в
 * минуле учасників не сповіщає (подія з `pastPin`). Нагадування майстру уточнити час
 * (`session.time_unpinned`) після перенесення — знову за новим часом.
 *
 * На паузі кампейну — лише уточнення в минуле (сесію зіграли до паузи; без точного часу її не
 * завершити), без зміни тривалості; усе інше — 409 `GAME_INVALID_TRANSITION`.
 *
 * Скасовану сесію ваншота (гра `recruiting`/`started`) теж можна перенести на майбутній час: вона
 * знову `scheduled` без причини скасування, відповіді учасників скидаються, а подія
 * `session.rescheduled` повідомляє їх про новий час. Гра заблокована FOR UPDATE, тож паралельне
 * «скасувати гру» не залишить `scheduled`-сесію в скасованій грі. Кампейн — як раніше, 409.
 *
 * Ваншот має одну сесію, тож дата гри — це дата цієї сесії: під блокуванням гри (FOR UPDATE)
 * перенесення змінює і `games.starts_at` (тривалість, вікно), і слот сесії `rule_starts_at`.
 * Інакше пошук бачив би стару дату, а зміна тривалості повертала б на неї сесію.
 *
 * Той самий час без зміни вікна й тривалості — 409 `SESSION_NOT_MOVED`: інакше відповіді учасників
 * зникали б, а сповіщення казало б про перенесення, якого немає. `allowSame` — для застосування
 * голосування: перемогти може й теперішній час, а повтор після збою має пройти.
 */
export async function rescheduleSession(
  deps: AppDeps,
  userId: number,
  sessionId: number,
  body: unknown,
  opts: { allowSame?: boolean } = {},
): Promise<SessionDto> {
  const input = rescheduleSessionInputSchema.parse(body);
  const g = await loadForGm(deps, userId, sessionId, true);
  const now = new Date();
  const startsAt = new Date(input.startsAt);
  const { from, pastPin } = await deps.db.transaction(async (tx) => {
    // `kind` змінюється лише з ваншота на кампейн, тож для кампейну X не знадобиться.
    const { game, session } = await lockScheduled(tx, g.id, sessionId, {
      gameLock: g.kind === 'oneshot' ? 'update' : 'share',
      startedOnPause: now,
      reviveOneshot: true,
    });
    const oneshot = game.kind === 'oneshot';
    const reviving = session.status === 'cancelled';
    if (reviving) {
      // Ваншот має одну дійсну сесію: поруч не має бути іншої запланованої чи завершеної.
      const [other] = await tx
        .select({ id: gameSessions.id })
        .from(gameSessions)
        .where(
          and(
            eq(gameSessions.gameId, game.id),
            ne(gameSessions.id, sessionId),
            inArray(gameSessions.status, ['scheduled', 'done']),
          ),
        )
        .limit(1);
      if (other) throw new AppError(409, 'SESSION_INVALID_STATE');
    }
    // Уточнення часу (вікно → точний) — будь-який момент усередині вікна, навіть якщо вікно
    // вже почалось чи минуло (сесію зіграли, а час уточнюють потім); інакше — лише майбутнє.
    const pinInWindow =
      !reviving &&
      input.startWindowMinutes === null &&
      session.startWindowMinutes !== null &&
      startsAt >= session.startsAt &&
      startsAt <= windowEnd(session.startsAt, session.startWindowMinutes);
    const pastPin = pinInWindow && startsAt <= now;
    const newDuration = input.durationMinutes ?? session.durationMinutes;
    if (game.status === 'paused' && !(pastPin && newDuration === session.durationMinutes)) {
      throw new AppError(409, 'GAME_INVALID_TRANSITION');
    }
    if (startsAt <= now && !pinInWindow) throw new AppError(422, 'GAME_IN_PAST');
    const next = {
      startsAt,
      durationMinutes: newDuration,
      startWindowMinutes:
        input.startWindowMinutes !== undefined
          ? input.startWindowMinutes
          : session.startWindowMinutes,
    };
    if (
      !opts.allowSame &&
      !reviving &&
      +next.startsAt === +session.startsAt &&
      next.durationMinutes === session.durationMinutes &&
      next.startWindowMinutes === session.startWindowMinutes
    ) {
      throw new AppError(409, 'SESSION_NOT_MOVED');
    }
    await tx
      .update(gameSessions)
      .set({
        ...next,
        rescheduled: true,
        unpinnedRemindedAt: null,
        // Підсумок скасованої сесії — не про нову гру.
        ...(reviving
          ? {
              status: 'scheduled' as const,
              cancelReason: null,
              summary: null,
              summarySentAt: null,
            }
          : {}),
        ...(oneshot ? { ruleStartsAt: startsAt } : {}),
      })
      .where(eq(gameSessions.id, sessionId));
    if (oneshot) {
      // Гру, яку щойно почала автоматика (План 80), перенесли: вона ще не почалась — набір триває.
      const reopen =
        game.status === 'started' && startsAt > now && (await startedByAutomation(tx, g.id));
      await tx
        .update(games)
        .set({ ...next, ...(reopen ? { status: 'recruiting' as const, startedAt: null } : {}) })
        .where(eq(games.id, g.id));
    }
    // RSVP відповідали на старий час — після перенесення учасники відповідають наново.
    // Уточнення часу всередині вікна (майбутнього чи минулого) лише звужує вже погоджене
    // вікно — RSVP лишаються.
    if (!pinInWindow) {
      await tx.delete(sessionRsvp).where(eq(sessionRsvp.sessionId, sessionId));
      await clearRsvpDeclines(tx, sessionId);
    }
    return { from: session, pastPin };
  });
  await logEvent(deps.db, {
    type: 'session.rescheduled',
    userId,
    entityType: 'session',
    entityId: sessionId,
    payload: {
      gameId: g.id,
      from: from.startsAt.toISOString(),
      to: startsAt.toISOString(),
      durationMinutes: input.durationMinutes ?? from.durationMinutes,
      // Вікна початку до й після (`null` — точний час): сповіщення показує вікно чи точний час.
      fromWindowMinutes: from.startWindowMinutes,
      startWindowMinutes:
        input.startWindowMinutes !== undefined ? input.startWindowMinutes : from.startWindowMinutes,
      // Уточнення часу, що вже настав: учасників не сповіщаємо (сесія вже йде чи минула).
      ...(pastPin ? { pastPin: true } : {}),
    },
  });
  if (g.kind === 'oneshot') await markOwnChange(deps, userId, 'game', [g.id]);
  await afterGmSessionChange(deps, userId, g.id, sessionId);
  return reload(deps, userId, sessionId);
}

/**
 * Додаткова разова сесія кампейну (`origin='manual'`, без слоту правила) — застосування
 * разового голосування за час без цільової сесії (Plan 12). Лише майстер (перевіряє
 * викликач), гра набирає чи йде, час — ціла хвилина в майбутньому; тривалість — з гри;
 * `startWindowMinutes` — вікно початку (`null` — точний час). `check` — додаткові умови в тій
 * самій транзакції (гра заблокована `share`, з ним — `update`).
 * Подія `session.created` — учасникам сповіщення з RSVP-кнопками в Telegram.
 */
export async function createManualSession(
  deps: AppDeps,
  userId: number,
  gameId: number,
  startsAtIso: string,
  startWindowMinutes: number | null = null,
  options: {
    durationMinutes?: number;
    check?: (tx: Tx, game: GameRow, startsAt: Date, now: Date) => Promise<void>;
  } = {},
): Promise<SessionDto> {
  const { startsAt: iso, startWindowMinutes: window = null } = rescheduleSessionInputSchema.parse({
    startsAt: startsAtIso,
    startWindowMinutes,
  });
  const startsAt = new Date(iso);
  const now = new Date();
  if (startsAt <= now) throw new AppError(422, 'GAME_IN_PAST');
  const { check } = options;
  const sessionId = await deps.db.transaction(async (tx) => {
    const [game] = await tx
      .select()
      .from(games)
      .where(eq(games.id, gameId))
      .for(check ? 'update' : 'share');
    if (!game) throw new AppError(404, 'NOT_FOUND');
    if (!(await canSchedule(tx, game, userId))) throw new AppError(403, 'FORBIDDEN');
    if (!isRunning(game)) throw new AppError(409, 'GAME_INVALID_TRANSITION');
    await check?.(tx, game, startsAt, now);
    const [res] = await tx
      .insert(gameSessions)
      .values({
        gameId,
        startsAt,
        durationMinutes: options.durationMinutes ?? game.durationMinutes,
        startWindowMinutes: window,
        origin: 'manual',
        ruleStartsAt: null,
      })
      .$returningId();
    return res!.id;
  });
  await logEvent(deps.db, {
    type: 'session.created',
    userId,
    entityType: 'session',
    entityId: sessionId,
    payload: { gameId, startsAt: startsAt.toISOString(), startWindowMinutes: window },
  });
  await afterGmSessionChange(deps, userId, gameId, sessionId);
  return reload(deps, userId, sessionId);
}

/**
 * Час уже зайнятий сесією цієї гри: запланована сесія починається тієї ж миті, або її ще
 * створить розклад (слот далі за вікно матеріалізації). Слот, сесію якого скасували чи
 * перенесли, вільний.
 */
async function timeTaken(tx: Tx, game: GameRow, startsAt: Date): Promise<boolean> {
  const rows = await tx
    .select({
      status: gameSessions.status,
      startsAt: gameSessions.startsAt,
      ruleStartsAt: gameSessions.ruleStartsAt,
    })
    .from(gameSessions)
    .where(
      and(
        eq(gameSessions.gameId, game.id),
        or(eq(gameSessions.startsAt, startsAt), eq(gameSessions.ruleStartsAt, startsAt)),
      ),
    );
  if (rows.some((r) => r.status === 'scheduled' && +r.startsAt === +startsAt)) return true;
  if (!game.startsAt || rows.some((r) => r.ruleStartsAt && +r.ruleStartsAt === +startsAt)) {
    return false;
  }
  const slots = expandOccurrences(
    {
      startsAt: game.startsAt.toISOString(),
      durationMinutes: game.durationMinutes,
      recurrence: game.recurrence,
      weekdays: game.weekdays,
      timezone: game.timezone,
    },
    startsAt,
    new Date(startsAt.getTime() + 60_000),
  );
  return slots.some((s) => +s.start === +startsAt);
}

/**
 * `POST /api/games/:id/sessions`: майстер чи співмайстер додає майбутню сесію модуля чи кампанії
 * поза розкладом. Розклад не змінюється; учасники отримують `session.created`. У ваншота сесія
 * одна — 409 `GAME_INVALID_TRANSITION`; той самий час — 409 `SESSION_TIME_TAKEN`.
 */
export async function addSession(
  deps: AppDeps,
  userId: number,
  gameId: number,
  body: unknown,
): Promise<SessionDto> {
  const input = newSessionInputSchema.parse(body);
  const [game] = await deps.db.select().from(games).where(eq(games.id, gameId));
  if (!game) throw new AppError(404, 'NOT_FOUND');
  await assertCanSchedule(deps.db, game, userId);
  return createManualSession(deps, userId, gameId, input.startsAt, input.startWindowMinutes, {
    durationMinutes: input.durationMinutes,
    check: async (tx, g, startsAt, now) => {
      if (!isSeriesKind(g.kind)) throw new AppError(409, 'GAME_INVALID_TRANSITION');
      if (await timeTaken(tx, g, startsAt)) throw new AppError(409, 'SESSION_TIME_TAKEN');
      const [row] = await tx
        .select({ n: count() })
        .from(gameSessions)
        .where(
          and(
            eq(gameSessions.gameId, g.id),
            eq(gameSessions.origin, 'manual'),
            eq(gameSessions.status, 'scheduled'),
            gt(gameSessions.startsAt, now),
          ),
        );
      if ((row?.n ?? 0) >= MANUAL_SESSIONS_MAX) {
        throw new AppError(400, 'VALIDATION', { reason: 'TOO_MANY_SESSIONS' });
      }
    },
  });
}

/** Скасування окремої сесії з причиною (ваншот — 409 `ONESHOT_SESSION_CANCEL`: скасовують гру). */
export async function cancelSession(
  deps: AppDeps,
  userId: number,
  sessionId: number,
  body: unknown,
): Promise<SessionDto> {
  const input = cancelSessionInputSchema.parse(body);
  const g = await loadForGm(deps, userId, sessionId, true);
  await deps.db.transaction(async (tx) => {
    if (g.kind === 'oneshot') {
      // Гра → сесія. `kind` змінюється лише з ваншота на кампейн: якщо під блокуванням гра
      // ще ваншот — у нього скасовується вся гра, а не сесія (сесія й події не змінюються).
      const [game] = await tx.select().from(games).where(eq(games.id, g.id)).for('share');
      if (game?.kind === 'oneshot') throw new AppError(409, 'ONESHOT_SESSION_CANCEL');
    }
    await lockScheduled(tx, g.id, sessionId);
    await tx
      .update(gameSessions)
      .set({ status: 'cancelled', cancelReason: input.reason })
      .where(eq(gameSessions.id, sessionId));
  });
  await logEvent(deps.db, {
    type: 'session.cancelled',
    userId,
    entityType: 'session',
    entityId: sessionId,
    payload: { gameId: g.id, reason: input.reason },
  });
  await afterGmSessionChange(deps, userId, g.id, sessionId);
  return reload(deps, userId, sessionId);
}

/**
 * «Продовжити сесію» (лише майстер): сесія, що вже почалась і ще не завершена, триває довше на
 * `minutes` (крок 30 хв) — разом зсувається й автозавершення (План 80). Точний час обов'язковий
 * (з вікном — 409 `SESSION_TIME_APPROXIMATE`); ще не почалась — 409 `SESSION_NOT_STARTED`;
 * довше за `SESSION_DURATION_MAX` — 409 `SESSION_TOO_LONG`. Як і завершення, можна й на паузі
 * кампейну, якщо сесія почалась до неї. Учасників не сповіщає — лише оновлює їхні списки.
 */
export async function extendSession(
  deps: AppDeps,
  userId: number,
  sessionId: number,
  body: unknown,
): Promise<SessionDto> {
  const { minutes } = extendSessionInputSchema.parse(body);
  const g = await loadForGm(deps, userId, sessionId);
  const now = new Date();
  await deps.db.transaction(async (tx) => {
    const { session } = await lockScheduled(tx, g.id, sessionId, { startedOnPause: now });
    if (session.startWindowMinutes !== null) {
      throw new AppError(409, 'SESSION_TIME_APPROXIMATE', { sessionId });
    }
    if (session.startsAt > now) throw new AppError(409, 'SESSION_NOT_STARTED');
    const durationMinutes = session.durationMinutes + minutes;
    if (durationMinutes > SESSION_DURATION_MAX) throw new AppError(409, 'SESSION_TOO_LONG');
    await tx.update(gameSessions).set({ durationMinutes }).where(eq(gameSessions.id, sessionId));
  });
  await afterGmSessionChange(deps, userId, g.id, sessionId);
  return reload(deps, userId, sessionId);
}

/**
 * Завершення сесії, що вже почалась (з точним часом; з вікном — 409
 * `SESSION_TIME_APPROXIMATE`): присутність активних учасників + необов'язковий
 * підсумок (бачать лише майстер і активні учасники); `sendSummary` — одразу надіслати його
 * учасникам (як `sendSessionSummary`; без підсумку → 422 `SUMMARY_EMPTY`). Невідомий чи
 * колишній учасник у присутності → 400. Після завершення вікно матеріалізації зсувається.
 * Дозволено й на паузі кампейну: сесію зіграли до паузи (нових сесій пауза не створює).
 *
 * Сесію, яку вже провела автоматика (План 80), майстер так само підтверджує й виправляє:
 * присутність замінюється його відміткою, порожній підсумок наявного не стирає,
 * а сесія стає проведеною ним самим (без нової події — учасників уже запрошено оцінити).
 */
export async function finishSession(
  deps: AppDeps,
  userId: number,
  sessionId: number,
  body: unknown,
): Promise<SessionDto> {
  const input = finishSessionInputSchema.parse(body);
  const g = await loadForGm(deps, userId, sessionId);
  if (input.sendSummary && !input.summary) throw new AppError(422, 'SUMMARY_EMPTY');
  const now = new Date();
  let sent: NotificationRow[] = [];
  let corrected = false;
  const attendance = await deps.db.transaction(async (tx) => {
    const auto = await lockAutoDone(tx, g.id, sessionId);
    corrected = auto !== null;
    const session =
      auto ?? (await lockScheduled(tx, g.id, sessionId, { startedOnPause: now })).session;
    // Сесію з приблизним часом спершу треба уточнити (перенесенням на точний час).
    if (session.startWindowMinutes !== null) {
      throw new AppError(409, 'SESSION_TIME_APPROXIMATE', { sessionId });
    }
    if (session.startsAt > now) throw new AppError(409, 'SESSION_INVALID_STATE');
    // FOR SHARE гри блокує лише виключення/бан (беруть X). Склад не заморожено: вихід із
    // гри (теж FOR SHARE) чи видалення акаунта можуть пройти паралельно. Присутність щойно
    // вибулого учасника нешкідлива — це лише історія сесії.
    const publicIds = input.attendance.map((a) => a.publicId);
    const members = publicIds.length
      ? await tx
          .select({ userId: gameMembers.userId, publicId: users.publicId })
          .from(gameMembers)
          .innerJoin(users, eq(users.id, gameMembers.userId))
          .where(
            and(
              eq(gameMembers.gameId, g.id),
              isNull(gameMembers.leftAt),
              inArray(users.publicId, publicIds),
            ),
          )
      : [];
    const byPublicId = new Map(members.map((m) => [m.publicId, m.userId]));
    if (byPublicId.size !== publicIds.length) {
      throw new AppError(400, 'VALIDATION', { reason: 'UNKNOWN_MEMBER' });
    }
    const rows = input.attendance.map((a) => ({
      sessionId,
      userId: byPublicId.get(a.publicId)!,
      present: a.present,
    }));
    // Виправлення автоматики: зняти «був» можна, але право на оцінку лишається
    // (`withKeptRatings`); позначки тих, кого в списку немає (вийшли), не чіпаємо.
    const toWrite = auto
      ? await withKeptRatings(
          tx,
          auto,
          rows.map((r) => r.userId),
          rows,
        )
      : rows;
    if (auto && rows.length) {
      await tx.delete(sessionAttendance).where(
        and(
          eq(sessionAttendance.sessionId, sessionId),
          inArray(
            sessionAttendance.userId,
            rows.map((r) => r.userId),
          ),
        ),
      );
    }
    if (toWrite.length) {
      await tx.insert(sessionAttendance).values(toWrite.map((r) => ({ ...r, sessionId })));
    }
    const alreadySent = auto?.summarySentAt != null;
    const send = input.sendSummary && !alreadySent;
    await tx
      .update(gameSessions)
      .set({
        status: 'done',
        ...(auto
          ? { autoDone: false, ...(input.summary ? { summary: input.summary } : {}) }
          : { summary: input.summary, doneAt: now }),
        ...(send ? { summarySentAt: now } : {}),
      })
      .where(eq(gameSessions.id, sessionId));
    if (send) {
      sent = await notifySummary(deps, tx, g, { ...session, summary: input.summary });
    }
    // Проведена сесія одразу знімає «мертвість» і адмінське звільнення (до наступної сесії).
    await tx
      .update(games)
      .set({ deadAt: null, deadExemptUntilSession: false, ...keepUpdatedAt })
      .where(
        and(
          eq(games.id, g.id),
          or(isNotNull(games.deadAt), eq(games.deadExemptUntilSession, true)),
        ),
      );
    return rows;
  });
  if (corrected) {
    await afterGmSessionChange(deps, userId, g.id, sessionId);
    emitNotificationsNew(deps, sent);
    return reload(deps, userId, sessionId);
  }
  await logEvent(deps.db, {
    type: 'session.done',
    userId,
    entityType: 'session',
    entityId: sessionId,
    payload: {
      gameId: g.id,
      present: attendance.filter((a) => a.present).map((a) => a.userId),
      absent: attendance.filter((a) => !a.present).map((a) => a.userId),
    },
  });
  // Нові сесії з матеріалізації створив сам майстер своєю дією — для нього не «нові».
  if ((await materializeSessions(deps, g.id, now)) > 0) {
    await markGameSessionsViewed(deps, userId, g.id);
  }
  await afterGmSessionChange(deps, userId, g.id, sessionId);
  emitNotificationsNew(deps, sent);
  return reload(deps, userId, sessionId);
}

// ---------- підсумок проведеної сесії ----------

/**
 * Блокування гра (FOR SHARE) → сесія (FOR UPDATE), як у `lockScheduled`, але сесія має бути
 * проведеною (`done`); стан гри не важливий — підсумок можна дописати й після її завершення.
 */
async function lockDone(tx: Tx, gameId: number, sessionId: number): Promise<SessionRow> {
  const [game] = await tx
    .select({ id: games.id })
    .from(games)
    .where(eq(games.id, gameId))
    .for('share');
  if (!game) throw new AppError(404, 'NOT_FOUND');
  const [session] = await tx
    .select()
    .from(gameSessions)
    .where(eq(gameSessions.id, sessionId))
    .for('update');
  if (!session) throw new AppError(404, 'NOT_FOUND');
  if (session.status !== 'done') throw new AppError(409, 'SESSION_INVALID_STATE');
  return session;
}

/**
 * Сповіщення `session.summary` (категорія «Розклад», сайт + Telegram) усім, хто був активним
 * учасником гри на час сесії (вступив не пізніше початку й не вийшов до нього), крім майстра;
 * лише активним акаунтам, без забанених у цій грі й тих, хто вимкнув «Розклад» на сайті.
 * Викликати в транзакції, що тримає сесію FOR UPDATE і ставить `summary_sent_at`;
 * `emitNotificationsNew` — після коміту.
 */
async function notifySummary(
  deps: AppDeps,
  tx: Tx,
  game: Pick<GameRow, 'id' | 'title' | 'gmUserId'>,
  session: Pick<SessionRow, 'id' | 'startsAt' | 'summary'>,
): Promise<NotificationRow[]> {
  const members = await tx
    .select({ userId: gameMembers.userId })
    .from(gameMembers)
    .innerJoin(users, eq(users.id, gameMembers.userId))
    .where(
      and(
        eq(gameMembers.gameId, game.id),
        lte(gameMembers.joinedAt, session.startsAt),
        or(isNull(gameMembers.leftAt), gt(gameMembers.leftAt, session.startsAt)),
        ne(gameMembers.userId, game.gmUserId),
        eq(users.status, 'active'),
        notExists(
          tx
            .select({ id: gameBans.userId })
            .from(gameBans)
            .where(and(eq(gameBans.gameId, game.id), eq(gameBans.userId, gameMembers.userId))),
        ),
      ),
    );
  const params = {
    gameId: game.id,
    gameTitle: game.title,
    sessionId: session.id,
    startsAt: session.startsAt.toISOString(),
    excerpt: summaryExcerpt(session.summary ?? ''),
  };
  const planned = [...new Set(members.map((m) => m.userId))].map((userId) => ({
    userId,
    type: 'session.summary' as const,
    category: 'schedule' as const,
    params,
    entityType: 'session',
    entityId: session.id,
  }));
  const kept = await dropSiteMuted(tx, planned);
  const rows: NotificationRow[] = [];
  for (const n of kept) {
    const row = await createNotification(deps, tx, n);
    if (row) rows.push(row);
  }
  return rows;
}

/**
 * Майстер задає чи змінює підсумок проведеної сесії (порожній — прибрати). Уже надісланий
 * підсумок після редагування повторно не розсилається.
 */
export async function setSessionSummary(
  deps: AppDeps,
  userId: number,
  sessionId: number,
  body: unknown,
): Promise<SessionDto> {
  const input = sessionSummaryInputSchema.parse(body);
  const g = await loadForGm(deps, userId, sessionId);
  await deps.db.transaction(async (tx) => {
    await lockDone(tx, g.id, sessionId);
    await tx
      .update(gameSessions)
      .set({ summary: input.summary })
      .where(eq(gameSessions.id, sessionId));
  });
  await afterGmSessionChange(deps, userId, g.id, sessionId);
  return reload(deps, userId, sessionId);
}

/**
 * «Надіслати учасникам»: один раз на сесію (`summary_sent_at`; повторно → 409
 * `SUMMARY_ALREADY_SENT`), порожній підсумок → 422 `SUMMARY_EMPTY`.
 */
export async function sendSessionSummary(
  deps: AppDeps,
  userId: number,
  sessionId: number,
): Promise<SessionDto> {
  const g = await loadForGm(deps, userId, sessionId);
  const sent = await deps.db.transaction(async (tx) => {
    const session = await lockDone(tx, g.id, sessionId);
    // Зігране поза сайтом — лише історія, без сповіщень (підсумок учасники бачать на сторінці гри).
    if (session.historyOnly) throw new AppError(409, 'SESSION_INVALID_STATE');
    if (session.summarySentAt) throw new AppError(409, 'SUMMARY_ALREADY_SENT');
    if (!session.summary?.trim()) throw new AppError(422, 'SUMMARY_EMPTY');
    await tx
      .update(gameSessions)
      .set({ summarySentAt: new Date() })
      .where(eq(gameSessions.id, sessionId));
    return notifySummary(deps, tx, g, session);
  });
  await afterGmSessionChange(deps, userId, g.id, sessionId);
  emitNotificationsNew(deps, sent);
  return reload(deps, userId, sessionId);
}
