import { and, asc, eq, gte, inArray, isNull, ne } from 'drizzle-orm';
import {
  type AvailabilityDayDto,
  type AvailabilityDto,
  type BusyInterval,
  COMMON_TIMES_DEFAULT_WEEKS,
  type CommonTimesDto,
  type CommonTimesParticipantDto,
  type CommonTimesPerson,
  commonTimesQuerySchema,
  commonTimesWindow,
  findCommonTimes,
  isSeriesKind,
  subtractSlots,
  type Weekday,
} from '@nri/shared';
import type { AppDeps } from '../app.js';
import { gameBusyIntervalsForUsers } from '../calendar/game-busy.service.js';
import {
  availabilityBusyDates,
  availabilityBusySlots,
  availabilityDays,
  availabilitySlots,
  gameMembers,
  games,
  users,
} from '../db/schema/index.js';
import { isHiddenFromNonGm } from '../games/games.visibility.js';
import { importedBusyForUsers } from './ical/calendar-import.service.js';
import { AppError } from '../http/errors.js';

type GameRow = typeof games.$inferSelect;

/** Учасник підбору: майстер або активний учасник гри з його календарем. */
export interface SchedulingParticipant {
  userId: number;
  nickname: string | null;
  isGm: boolean;
  /** Пояс акаунта: у ньому задано вільні й зайняті інтервали та зайняті дати. */
  timezone: string;
  slots: AvailabilityDto['slots'];
  busySlots: AvailabilityDto['slots'];
  busyDates: string[];
  /** Особливі дні від учорашнього дня (замінюють типовий тиждень на свою дату). */
  days: AvailabilityDayDto[];
}

/** Зовнішня зайнятість одного користувача (див. `collectBusy`). */
export interface ParticipantBusy {
  intervals: BusyInterval[];
  /**
   * Є чинний імпорт iCal: у ньому відоме лише зайняте, решта — «невідомо».
   */
  imported: boolean;
}

/**
 * Майстер і активні учасники (`left_at IS NULL`) гри разом із тижневими інтервалами й зайнятими
 * датами — 4 запити незалежно від розміру групи. Майстер — першим, далі за часом вступу.
 * Видалених акаунтів (лишаються у складі завершених ігор) немає: їхній календар прихований.
 */
export async function loadParticipants(
  deps: AppDeps,
  game: Pick<GameRow, 'id' | 'gmUserId'>,
): Promise<SchedulingParticipant[]> {
  const { db } = deps;
  const members = await db
    .select({ userId: gameMembers.userId })
    .from(gameMembers)
    .where(and(eq(gameMembers.gameId, game.id), isNull(gameMembers.leftAt)))
    .orderBy(asc(gameMembers.joinedAt), asc(gameMembers.id));
  const ids = [game.gmUserId, ...members.map((m) => m.userId).filter((u) => u !== game.gmUserId)];
  const fromDate = new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10);
  const [people, slots, busySlots, busy, days] = await Promise.all([
    db
      .select({ id: users.id, nickname: users.nickname, timezone: users.timezone })
      .from(users)
      .where(and(inArray(users.id, ids), ne(users.status, 'deleted'))),
    db
      .select()
      .from(availabilitySlots)
      .where(inArray(availabilitySlots.userId, ids))
      .orderBy(asc(availabilitySlots.weekday), asc(availabilitySlots.startMin)),
    db
      .select()
      .from(availabilityBusySlots)
      .where(inArray(availabilityBusySlots.userId, ids))
      .orderBy(asc(availabilityBusySlots.weekday), asc(availabilityBusySlots.startMin)),
    db.select().from(availabilityBusyDates).where(inArray(availabilityBusyDates.userId, ids)),
    db
      .select()
      .from(availabilityDays)
      .where(and(inArray(availabilityDays.userId, ids), gte(availabilityDays.date, fromDate))),
  ]);
  const weekOf = (rows: typeof slots, id: number) =>
    rows
      .filter((s) => s.userId === id)
      .map((s) => ({ weekday: s.weekday as Weekday, startMin: s.startMin, endMin: s.endMin }));
  const byId = new Map(people.map((p) => [p.id, p]));
  return ids
    .filter((id) => byId.has(id))
    .map((id) => {
      const u = byId.get(id)!;
      return {
        userId: id,
        nickname: u.nickname,
        isGm: id === game.gmUserId,
        timezone: u.timezone,
        slots: weekOf(slots, id),
        // Як у `getAvailability`: вільне перемагає.
        busySlots: subtractSlots(weekOf(busySlots, id), weekOf(slots, id)),
        busyDates: busy.filter((b) => b.userId === id).map((b) => b.date),
        days: days
          .filter((d) => d.userId === id)
          .map((d) => ({ date: d.date, slots: d.slots, busySlots: d.busySlots })),
      };
    });
}

/**
 * Зайнятість учасників у `[from, to)`: сесії інших ігор (`gameBusyIntervalsForUsers`, з
 * повагою до `calendar_autobusy` і закріплень; без сесій самої гри `excludeGameId`) і
 * імпортовані з iCal інтервали (`importedBusyForUsers`, пакетно). `imported: true` — у
 * користувача чинний імпорт (успішно синхронізований, не «зламаний»).
 */
export async function collectBusy(
  deps: AppDeps,
  userIds: readonly number[],
  from: Date,
  to: Date,
  opts: { excludeGameId?: number; now?: Date } = {},
): Promise<Map<number, ParticipantBusy>> {
  const [gameBusy, imported] = await Promise.all([
    gameBusyIntervalsForUsers(deps, userIds, from, to, opts.now),
    importedBusyForUsers(deps.db, userIds, from, to),
  ]);
  const out = new Map<number, ParticipantBusy>();
  for (const u of userIds) {
    const intervals = (gameBusy.get(u) ?? [])
      .filter((b) => b.gameId !== opts.excludeGameId)
      .map((b) => ({ start: b.start, end: b.end }));
    const ical = imported.get(u);
    if (ical) {
      intervals.push(...ical);
      intervals.sort((a, b) => a.start.getTime() - b.start.getTime());
    }
    out.set(u, { intervals, imported: ical !== undefined });
  }
  return out;
}

/**
 * Учасники підбору (майстер і активні учасники) з календарями й зовнішньою зайнятістю в
 * `[busyWindow.from, busyWindow.to)` (без сесій самої гри) — вхід для `evaluateGrid` /
 * `findCommonTimes`. `participants` — у тому самому порядку, що й `people`.
 */
export async function schedulingPeople(
  deps: AppDeps,
  game: Pick<GameRow, 'id' | 'gmUserId'>,
  busyWindow: { from: Date; to: Date },
  now?: Date,
): Promise<{ participants: CommonTimesParticipantDto[]; people: CommonTimesPerson[] }> {
  const participants = await loadParticipants(deps, game);
  const busy = await collectBusy(
    deps,
    participants.map((p) => p.userId),
    busyWindow.from,
    busyWindow.to,
    { excludeGameId: game.id, now },
  );
  const people: CommonTimesPerson[] = participants.map((p) => {
    const b = busy.get(p.userId) ?? { intervals: [], imported: false };
    return {
      userId: p.userId,
      timezone: p.timezone,
      slots: p.slots,
      busySlots: p.busySlots,
      busyDates: p.busyDates,
      days: p.days,
      busy: b.intervals,
      hasCalendar:
        p.slots.length > 0 ||
        p.busySlots.length > 0 ||
        p.days.some((d) => d.slots.length > 0 || d.busySlots.length > 0) ||
        b.imported,
    };
  });
  return {
    participants: participants.map((p, i) => ({
      userId: p.userId,
      nickname: p.nickname,
      isGm: p.isGm,
      hasCalendar: people[i]!.hasCalendar,
    })),
    people,
  };
}

/**
 * Підбір для гри у вікні `[from, to)` без перевірки прав — для повторного використання
 * (голосування заповнює варіанти, розумне перенесення шукає альтернативи на тижні сесії).
 * Разові ігри (oneshot) отримують лише разові кандидати.
 */
export async function computeCommonTimes(
  deps: AppDeps,
  game: GameRow,
  window: { from: Date; to: Date },
  opts: {
    top?: number;
    now?: Date;
    /** Разові кандидати, яких не пропонувати (розумне перенесення: поточний час сесії тощо). */
    excludeOneOff?: (start: Date, end: Date) => boolean;
  } = {},
): Promise<CommonTimesDto> {
  // Кандидат, що починається біля кінця вікна, триває ще `durationMinutes` — зайнятість
  // потрібна до `to + durationMinutes`.
  const { participants, people } = await schedulingPeople(
    deps,
    game,
    { from: window.from, to: new Date(window.to.getTime() + game.durationMinutes * 60_000) },
    opts.now,
  );
  const found = findCommonTimes({
    timezone: game.timezone,
    durationMinutes: game.durationMinutes,
    from: window.from,
    to: window.to,
    people,
    regular: isSeriesKind(game.kind),
    top: opts.top,
    excludeOneOff: opts.excludeOneOff,
  });
  return {
    timezone: game.timezone,
    durationMinutes: game.durationMinutes,
    from: window.from.toISOString(),
    to: window.to.toISOString(),
    participants,
    noCalendars: people.every((p) => !p.hasCalendar),
    ...found,
  };
}

/** Гра, якою керує `userId`: невідома/прихована → 404, чужа → 403 `FORBIDDEN`. */
export async function loadGmGame(deps: AppDeps, userId: number, gameId: number): Promise<GameRow> {
  const [g] = await deps.db.select().from(games).where(eq(games.id, gameId));
  if (!g) throw new AppError(404, 'NOT_FOUND');
  if (g.gmUserId !== userId) {
    if (isHiddenFromNonGm(g)) throw new AppError(404, 'NOT_FOUND');
    throw new AppError(403, 'FORBIDDEN');
  }
  return g;
}

/**
 * `GET /api/games/:id/common-times` — лише майстер гри. Будь-який статус гри (зокрема пауза:
 * майстер планує відновлення). `weeks` (1–8, за замовчуванням 4) від «зараз» або `weekOf` —
 * один тиждень пн–нд у поясі гри.
 */
export async function getCommonTimes(
  deps: AppDeps,
  userId: number,
  gameId: number,
  rawQuery: unknown,
  now: Date = new Date(),
): Promise<CommonTimesDto> {
  const game = await loadGmGame(deps, userId, gameId);
  const q = commonTimesQuerySchema.parse(rawQuery);
  const window = commonTimesWindow(game.timezone, now, {
    weeks: q.weeks ?? COMMON_TIMES_DEFAULT_WEEKS,
    weekOf: q.weekOf,
  });
  return computeCommonTimes(deps, game, window, { now });
}
