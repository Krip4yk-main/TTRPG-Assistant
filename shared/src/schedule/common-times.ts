import type { AvailabilityDayDto, AvailabilityDto } from '../contracts/availability.js';
import {
  COMMON_TIMES_STEP_MINUTES,
  COMMON_TIMES_TOP,
  UNCONFIRMED_WAKING_WINDOW,
  type CommonTimeStatus,
  type OneOffCandidateDto,
  type RegularCandidateDto,
} from '../contracts/scheduling.js';
import {
  classifySegments,
  segmentsFitSlots,
  segmentsFromParts,
  weekCalendar,
  type BusyInterval,
} from './fit.js';
import {
  dayNumber,
  fromDayNumber,
  toZoned,
  weekdayOf,
  zonedToUtc,
  type Weekday,
  type ZonedParts,
} from './tz.js';

const MINUTE = 60_000;
const DAY = 86_400_000;

/** «Час неспання» як тижневі слоти. */
const WAKING_SLOTS = ([0, 1, 2, 3, 4, 5, 6] as const).map((weekday) => ({
  weekday,
  startMin: UNCONFIRMED_WAKING_WINDOW.startMin,
  endMin: UNCONFIRMED_WAKING_WINDOW.endMin,
}));

/** Учасник підбору: календар у його власному поясі + уже зібрані зайняті проміжки. */
export interface CommonTimesPerson {
  userId: number;
  /** Пояс акаунта: у ньому задано `slots`, `busySlots` і `busyDates`. */
  timezone: string;
  slots: AvailabilityDto['slots'];
  busySlots?: AvailabilityDto['slots'];
  busyDates: readonly string[];
  /** Особливі дні (замінюють типовий тиждень на свою дату). */
  days?: readonly AvailabilityDayDto[];
  /** Зайнятість: сесії інших ігор, імпортовані інтервали тощо (UTC). */
  busy: readonly BusyInterval[];
  /**
   * Чи є в учасника календар: вільні чи зайняті інтервали АБО імпортована зайнятість. «Може» —
   * лише у вільному; без календаря чи без вільного — «не може» (конфлікт) або «невідомо».
   */
  hasCalendar: boolean;
}

export interface CommonTimesInput {
  /** Пояс гри: сітка кандидатів — у ньому. */
  timezone: string;
  durationMinutes: number;
  from: Date;
  to: Date;
  people: readonly CommonTimesPerson[];
  /** Чи шукати регулярні кандидати (для разових ігор — ні). За замовчуванням так. */
  regular?: boolean;
  /** Скільки кандидатів кожного виду повернути; за замовчуванням 5. */
  top?: number;
  /** Крок сітки, хв; за замовчуванням 30. */
  stepMinutes?: number;
  /**
   * Разові кандидати, яких не пропонувати (до вибору топу, тож вони не витісняють сусідів):
   * розумне перенесення прибирає поточний час сесії й час інших сесій гри.
   */
  excludeOneOff?: (start: Date, end: Date) => boolean;
}

export interface CommonTimesResult {
  regular: RegularCandidateDto[];
  oneOff: OneOffCandidateDto[];
}

/** Точка сітки: можливий початок сесії. */
export interface GridPoint {
  start: Date;
  end: Date;
  /** День тижня й хвилини від півночі в поясі гри. */
  weekday: Weekday;
  startMin: number;
}

/**
 * Вікно підбору `[from, to)`. `weekOf` (`YYYY-MM-DD`) — тиждень пн 00:00 … наступний пн 00:00
 * у поясі гри, що містить цю дату; інакше `weeks` тижнів від `now`. Початок не раніший за
 * `now`; якщо вікно вже минуло, `from ≥ to` (порожній результат).
 */
export function commonTimesWindow(
  tz: string,
  now: Date,
  opts: { weeks: number; weekOf?: string },
): { from: Date; to: Date } {
  if (opts.weekOf) {
    const [y, m, d] = opts.weekOf.split('-').map(Number) as [number, number, number];
    const monday = dayNumber(y, m, d) - weekdayOf(y, m, d);
    const at = (n: number) => zonedToUtc({ ...fromDayNumber(n), hour: 0, minute: 0 }, tz);
    const start = at(monday);
    const to = at(monday + 7);
    return { from: start < now ? now : start, to };
  }
  return { from: now, to: new Date(now.getTime() + opts.weeks * 7 * DAY) };
}

/**
 * Усі початки сесії в `[from, to)` на сітці `step` хв локального часу гри. Локальний час,
 * якого не існує (весняний перехід), пропускається; осіннє перекриття дає раніший момент.
 */
export function commonTimesGrid(
  tz: string,
  from: Date,
  to: Date,
  durationMinutes: number,
  step = COMMON_TIMES_STEP_MINUTES,
): GridPoint[] {
  if (!(from < to)) return [];
  const a = toZoned(from, tz);
  const b = toZoned(to, tz);
  const first = dayNumber(a.year, a.month, a.day);
  const last = dayNumber(b.year, b.month, b.day);
  const dur = durationMinutes * MINUTE;
  const out: GridPoint[] = [];
  for (let n = first; n <= last; n++) {
    const date = fromDayNumber(n);
    const weekday = weekdayOf(date.year, date.month, date.day);
    for (let min = 0; min < 1440; min += step) {
      const hour = Math.floor(min / 60);
      const minute = min % 60;
      const start = zonedToUtc({ ...date, hour, minute }, tz);
      if (start < from || start >= to) continue;
      const back = toZoned(start, tz);
      if (back.day !== date.day || back.hour !== hour || back.minute !== minute) continue;
      out.push({ start, end: new Date(start.getTime() + dur), weekday, startMin: min });
    }
  }
  return out;
}

/** Перевірка перетину з набором інтервалів за O(log n): префіксний максимум кінців. */
function busyChecker(intervals: readonly BusyInterval[]): (s: number, e: number) => boolean {
  const sorted = intervals
    .map((i) => [i.start.getTime(), i.end.getTime()] as const)
    .filter(([s, e]) => s < e)
    .sort((x, y) => x[0] - y[0]);
  const starts = sorted.map((i) => i[0]);
  const maxEnd: number[] = [];
  let m = -Infinity;
  for (const [, e] of sorted) maxEnd.push((m = Math.max(m, e)));
  return (s, e) => {
    // Кількість інтервалів зі start < e.
    let lo = 0;
    let hi = starts.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (starts[mid]! < e) lo = mid + 1;
      else hi = mid;
    }
    return lo > 0 && maxEnd[lo - 1]! > s;
  };
}

/** Оцінка однієї сесії для одного учасника. */
export interface CommonTimeVerdict {
  status: CommonTimeStatus;
  /** «Невідомо», бо сесія виходить за вільні інтервали, які в учасника є. */
  outsideSlots: boolean;
  /** «Невідомо» учасника з календарем поза `UNCONFIRMED_WAKING_WINDOW` його поясу. */
  night: boolean;
}

/**
 * Оцінює кожну точку сітки для кожного учасника. Порядок результату — як `people`.
 *
 * Правило — `classifySegments` (сесія, розбита по днях у поясі учасника) плюс перетин із `busy`:
 * зачіпає зайняте — «не може»; цілком у вільному — «може»; решта — «невідомо».
 */
export function evaluateGrid(
  points: readonly GridPoint[],
  people: readonly CommonTimesPerson[],
): CommonTimeVerdict[][] {
  const partsCache = new Map<string, { s: ZonedParts[]; e: ZonedParts[] }>();
  const partsFor = (tz: string) => {
    let c = partsCache.get(tz);
    if (!c) {
      c = { s: points.map((p) => toZoned(p.start, tz)), e: points.map((p) => toZoned(p.end, tz)) };
      partsCache.set(tz, c);
    }
    return c;
  };
  return people.map((person) => {
    const parts = partsFor(person.timezone);
    const calendar = weekCalendar(person);
    const hasSlots = calendar.slots.length > 0;
    const isBusy = busyChecker(person.busy);
    return points.map((p, i): CommonTimeVerdict => {
      const segs = segmentsFromParts(parts.s[i]!, parts.e[i]!);
      const kind = isBusy(p.start.getTime(), p.end.getTime())
        ? 'busy'
        : classifySegments(segs, calendar);
      if (kind === 'busy') return { status: 'cannot', outsideSlots: false, night: false };
      if (kind === 'free') return { status: 'can', outsideSlots: false, night: false };
      return {
        status: 'unknown',
        outsideSlots: hasSlots,
        night: person.hasCalendar && !segmentsFitSlots(segs, WAKING_SLOTS),
      };
    });
  });
}

function counts(statuses: readonly { status: CommonTimeStatus }[]) {
  let can = 0;
  let cannot = 0;
  let unknown = 0;
  for (const s of statuses) {
    if (s.status === 'can') can++;
    else if (s.status === 'cannot') cannot++;
    else unknown++;
  }
  return { can, cannot, unknown };
}

/**
 * Статус учасника для регулярного кандидата з `n` сесій — більшість тижнів: «може», якщо може
 * на > половині сесій; «не може», якщо не може на ≥ половині; інакше «невідомо». Кожен тиждень
 * оцінено окремо: разові винятки (зайнята дата, сесія іншої гри, подія календаря) і тижні, коли
 * сесія виходить за вільні інтервали (зсув DST між поясами, ніч переходу), знімають лише свій
 * тиждень (`weeksCan < weeks`); `outsideSlotsWeeks` — скільки тижнів саме поза вільними.
 */
export function regularStatus(
  verdicts: readonly Pick<CommonTimeVerdict, 'status' | 'outsideSlots'>[],
): {
  status: CommonTimeStatus;
  weeksCan: number;
  outsideSlotsWeeks: number;
} {
  const n = verdicts.length;
  const c = counts(verdicts);
  // Без жодного «може» — 0: інакше за «невідомо» видно, чи є в людини вільне взагалі.
  const outsideSlotsWeeks = c.can > 0 ? verdicts.filter((v) => v.outsideSlots).length : 0;
  const base = { weeksCan: c.can, outsideSlotsWeeks };
  if (c.can * 2 > n) return { status: 'can', ...base };
  if (c.cannot * 2 >= n && c.cannot > 0) return { status: 'cannot', ...base };
  return { status: 'unknown', ...base };
}

const WEEK_MIN = 7 * 1440;

/** Регулярні кандидати перетинаються в тижневому циклі (зокрема через північ і нд → пн). */
function weeklyClash(
  a: { weekday: number; startMin: number },
  b: { weekday: number; startMin: number },
  durationMinutes: number,
): boolean {
  const d = Math.abs(a.weekday * 1440 + a.startMin - (b.weekday * 1440 + b.startMin)) % WEEK_MIN;
  return Math.min(d, WEEK_MIN - d) < durationMinutes;
}

/**
 * Найкращі `top` кандидатів, що не перетинаються між собою (інакше топ заповнили б сусідні
 * точки сітки одного вечора). Без жодного «може» — лише непідтверджені (`unconfirmed`).
 */
function pickTop<T extends { can: number; unconfirmed?: true }>(
  sorted: readonly { c: T; t: number }[],
  top: number,
  clash: (a: T, b: T) => boolean,
): T[] {
  const out: T[] = [];
  for (const { c } of sorted) {
    if (out.length >= top) break;
    if (c.can < 1 && !c.unconfirmed) continue;
    if (out.some((o) => clash(o, c))) continue;
    out.push(c);
  }
  return out;
}

/**
 * Підбір спільного часу (чиста функція; дані збирає бекенд). Ранжування: більше «може»,
 * далі менше «не може», менше нічних «невідомо», (для регулярних — більше сумарних тижнів
 * «може»), далі раніше. Непідтверджені (жодного «може») — після решти й лише вдень.
 */
export function findCommonTimes(input: CommonTimesInput): CommonTimesResult {
  const top = input.top ?? COMMON_TIMES_TOP;
  const points = commonTimesGrid(
    input.timezone,
    input.from,
    input.to,
    input.durationMinutes,
    input.stepMinutes,
  );
  const verdicts = evaluateGrid(points, input.people);
  const durMs = input.durationMinutes * MINUTE;

  const unconfirmed = (
    can: number,
    night: number,
    statuses: readonly { status: CommonTimeStatus }[],
  ): { unconfirmed?: true } =>
    can === 0 &&
    night === 0 &&
    statuses.some((s, k) => s.status === 'unknown' && input.people[k]!.hasCalendar)
      ? { unconfirmed: true }
      : {};

  const oneOffAll = points.flatMap((p, i) => {
    if (input.excludeOneOff?.(p.start, p.end)) return [];
    const statuses = input.people.map((person, k) => ({
      userId: person.userId,
      status: verdicts[k]![i]!.status,
    }));
    const n = counts(statuses);
    const night = verdicts.filter((v) => v[i]!.night).length;
    const c: OneOffCandidateDto = {
      startsAt: p.start.toISOString(),
      endsAt: p.end.toISOString(),
      ...n,
      ...unconfirmed(n.can, night, statuses),
      statuses,
    };
    return [{ c, night, t: p.start.getTime() }];
  });
  oneOffAll.sort(
    (a, b) => b.c.can - a.c.can || a.c.cannot - b.c.cannot || a.night - b.night || a.t - b.t,
  );
  const startOf = (c: OneOffCandidateDto) => Date.parse(c.startsAt);
  const oneOff = pickTop(
    oneOffAll,
    top,
    (a, b) => startOf(a) < startOf(b) + durMs && startOf(b) < startOf(a) + durMs,
  );

  let regular: RegularCandidateDto[] = [];
  if (input.regular ?? true) {
    const groups = new Map<number, number[]>();
    points.forEach((p, i) => {
      const key = p.weekday * 1440 + p.startMin;
      const g = groups.get(key);
      if (g) g.push(i);
      else groups.set(key, [i]);
    });
    const all = [...groups.values()].map((idx) => {
      const p = points[idx[0]!]!;
      const statuses = input.people.map((person, k) => ({
        userId: person.userId,
        ...regularStatus(idx.map((i) => verdicts[k]![i]!)),
      }));
      const n = counts(statuses);
      const night = statuses.filter(
        (s, k) => s.status === 'unknown' && idx.some((i) => verdicts[k]![i]!.night),
      ).length;
      const c: RegularCandidateDto = {
        weekday: p.weekday,
        startMin: p.startMin,
        weeks: idx.length,
        firstStartsAt: p.start.toISOString(),
        ...n,
        ...unconfirmed(n.can, night, statuses),
        statuses,
      };
      const sum = statuses.reduce((s, x) => s + x.weeksCan, 0);
      return { c, night, t: p.start.getTime(), sum };
    });
    all.sort(
      (a, b) =>
        b.c.can - a.c.can ||
        a.c.cannot - b.c.cannot ||
        a.night - b.night ||
        b.sum - a.sum ||
        a.t - b.t,
    );
    regular = pickTop(all, top, (a, b) => weeklyClash(a, b, input.durationMinutes));
  }
  return { regular, oneOff };
}
