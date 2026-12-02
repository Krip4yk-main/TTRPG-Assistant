import {
  normalizeSlots,
  type AvailabilityDayDto,
  type AvailabilityDto,
  type DayRange,
} from '../contracts/availability.js';
import type { Occurrence } from './occurrences.js';
import {
  dayNumber,
  fromDayNumber,
  toZoned,
  weekdayOf,
  type Weekday,
  type ZonedParts,
} from './tz.js';

/** Горизонт оцінки відповідності календарю. */
export const FIT_HORIZON_DAYS = 28;

export type AvailabilityFit = 'full' | 'partial' | 'none';

const pad = (n: number) => String(n).padStart(2, '0');

/** Відрізок сесії в межах одного календарного дня поясу гравця. */
export interface DaySegment {
  /** `YYYY-MM-DD` у поясі гравця. */
  date: string;
  weekday: Weekday;
  /** Хвилини від початку дня, `0 ≤ startMin < endMin ≤ 1440`. */
  startMin: number;
  endMin: number;
}

/**
 * Відрізки сесії по календарних днях у поясі `tz` (через північ — кілька відрізків, що
 * стикуються о 24:00/0:00). Сесія, що закінчується рівно о 0:00, наступного дня не зачіпає.
 * Порожній масив — некоректний проміжок (кінець раніше початку).
 */
export function daySegments(o: Occurrence, tz: string): DaySegment[] {
  return segmentsFromParts(toZoned(o.start, tz), toZoned(o.end, tz));
}

/** Те саме з уже обчисленими локальними частинами початку й кінця (для пакетних обчислень). */
export function segmentsFromParts(a: ZonedParts, b: ZonedParts): DaySegment[] {
  const startDay = dayNumber(a.year, a.month, a.day);
  let endDay = dayNumber(b.year, b.month, b.day);
  let endMin = b.hour * 60 + b.minute;
  if (endMin === 0 && endDay > startDay) {
    endDay--;
    endMin = 1440;
  }
  if (endDay < startDay) return [];
  const out: DaySegment[] = [];
  for (let n = startDay; n <= endDay; n++) {
    const { year, month, day } = fromDayNumber(n);
    out.push({
      date: `${year}-${pad(month)}-${pad(day)}`,
      weekday: weekdayOf(year, month, day),
      startMin: n === startDay ? a.hour * 60 + a.minute : 0,
      endMin: n === endDay ? endMin : 1440,
    });
  }
  return out;
}

/** Кожен відрізок лежить цілком в одному (злитому, див. `normalizeSlots`) слоті свого дня. */
export function segmentsFitSlots(
  segs: readonly DaySegment[],
  slots: AvailabilityDto['slots'],
): boolean {
  if (segs.length === 0) return false;
  return segs.every((g) =>
    slots.some((s) => s.weekday === g.weekday && s.startMin <= g.startMin && g.endMin <= s.endMin),
  );
}

/** Хоч один відрізок припадає на зайняту дату. */
export function segmentsTouchBusyDate(segs: readonly DaySegment[], busy: Set<string>): boolean {
  return segs.some((g) => busy.has(g.date));
}

/** Тижневий календар, підготовлений до перевірок (`weekCalendar`). */
export interface WeekCalendar {
  slots: AvailabilityDto['slots'];
  busySlots: AvailabilityDto['slots'];
  busyDates: Set<string>;
  /** Особливі дні за датою: замінюють типовий тиждень на свою дату. */
  days: Map<string, { slots: DayRange[]; busySlots: DayRange[] }>;
}

export const weekCalendar = (a: {
  slots: AvailabilityDto['slots'];
  busySlots?: AvailabilityDto['slots'];
  busyDates: readonly string[];
  days?: readonly AvailabilityDayDto[];
}): WeekCalendar => ({
  slots: normalizeSlots(a.slots),
  busySlots: a.busySlots ?? [],
  busyDates: new Set(a.busyDates),
  days: new Map((a.days ?? []).map((d) => [d.date, d])),
});

/**
 * Єдине правило календаря: зачіпає зайняту дату чи зайнятий інтервал — `busy`;
 * кожен денний відрізок цілком у вільному — `free`; решта — `unmarked` («невідомо»).
 * Відрізок особливого дня перевіряється за позначками цього дня, решта — за типовим тижнем.
 */
export function classifySegments(
  segs: readonly DaySegment[],
  c: WeekCalendar,
): 'free' | 'busy' | 'unmarked' {
  if (segmentsTouchBusyDate(segs, c.busyDates)) return 'busy';
  if (segs.length === 0) return 'unmarked';
  let free = true;
  for (const g of segs) {
    const day = c.days.get(g.date);
    const busy = day ? day.busySlots : c.busySlots.filter((s) => s.weekday === g.weekday);
    if (busy.some((s) => s.startMin < g.endMin && g.startMin < s.endMin)) return 'busy';
    const slots = day ? day.slots : c.slots.filter((s) => s.weekday === g.weekday);
    if (!slots.some((s) => s.startMin <= g.startMin && g.endMin <= s.endMin)) free = false;
  }
  return free ? 'free' : 'unmarked';
}

/** Зайнятий проміжок часу (напр. сесія гри, де гравець уже учасник). */
export interface BusyInterval {
  start: Date;
  end: Date;
}

/** Перетин напіввідкритих `[start, end)`: інтервали, що лише стикуються, не перетинаються. */
export const intervalsOverlap = (o: Occurrence, b: BusyInterval): boolean =>
  o.start.getTime() < b.end.getTime() && b.start.getTime() < o.end.getTime();

/**
 * `full` — підходять усі сесії; `partial` — щонайменше половина (але не всі);
 * інакше `none`. Порожній список → `none`. Сесія, що перетинається з будь-яким із
 * `busyIntervals` (зайнятість від ігор гравця), не підходить. Непозначений час підходить лише з
 * `includeUnmarked`; `unmarked` — серед придатних сесій є така.
 */
export function availabilityFit(
  occ: Occurrence[],
  a: AvailabilityDto,
  busyIntervals: readonly BusyInterval[] = [],
  opts: { includeUnmarked?: boolean } = {},
): { fit: AvailabilityFit; unmarked: boolean } {
  if (occ.length === 0) return { fit: 'none', unmarked: false };
  const calendar = weekCalendar(a);
  let free = 0;
  let unmarked = 0;
  for (const o of occ) {
    const segs = daySegments(o, a.timezone);
    if (segs.length === 0 || busyIntervals.some((b) => intervalsOverlap(o, b))) continue;
    const kind = classifySegments(segs, calendar);
    if (kind === 'free') free++;
    else if (kind === 'unmarked' && opts.includeUnmarked) unmarked++;
  }
  const ok = free + unmarked;
  const fit = ok === occ.length ? 'full' : ok * 2 >= occ.length ? 'partial' : 'none';
  return { fit, unmarked: fit !== 'none' && unmarked > 0 };
}
