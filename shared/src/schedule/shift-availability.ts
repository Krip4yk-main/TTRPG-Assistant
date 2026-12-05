import { normalizeSlots, type DayRange } from '../contracts/availability.js';
import { dayNumber, fromDayNumber, weekdayOf, type Weekday } from './tz.js';

/**
 * Перенесення позначок календаря при зміні часового поясу (План 66): позначки зберігають ті самі
 * реальні моменти. «Вівторок 19:00–23:00 за Києвом» → «вівторок 18:00–22:00 за Берліном»
 * (`deltaMin = −60`); що переходить через північ — на сусідній день (через неділю — на понеділок).
 * Клітинки по 30 хв: зміщення округлюється до 30 хв (пояси з :45 — найближча клітинка).
 */
type Slot = { weekday: Weekday; startMin: number; endMin: number };
type Day = { date: string; slots: DayRange[]; busySlots: DayRange[] };

const WEEK = 7 * 1440;

/** Різниця «новий мінус старий» у хвилинах, округлена до клітинки 30 хв. */
export function shiftDelta(fromOffsetMin: number, toOffsetMin: number): number {
  return Math.round((toOffsetMin - fromOffsetMin) / 30) * 30;
}

/** Тижневі інтервали, зсунуті на `delta` хв по колу тижня, поділені на межах діб. */
export function shiftWeekSlots(slots: readonly Slot[], delta: number): Slot[] {
  if (delta === 0) return normalizeSlots(slots);
  const out: Slot[] = [];
  for (const s of slots) {
    let a = s.weekday * 1440 + s.startMin + delta;
    let b = s.weekday * 1440 + s.endMin + delta;
    a = ((a % WEEK) + WEEK) % WEEK;
    b = a + (s.endMin - s.startMin);
    // Розрізаємо по межах діб (і кінця тижня — далі знову понеділок).
    while (a < b) {
      const dayStart = Math.floor(a / 1440) * 1440;
      const end = Math.min(b, dayStart + 1440);
      const weekday = (Math.floor(a / 1440) % 7) as Weekday;
      out.push({ weekday, startMin: a - dayStart, endMin: end - dayStart });
      a = end;
    }
  }
  return normalizeSlots(out);
}

const toNum = (date: string) => {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return dayNumber(y, m, d);
};
const toDate = (n: number) => {
  const { year, month, day } = fromDayNumber(n);
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
};
const weekdayOfNum = (n: number) => {
  const { year, month, day } = fromDayNumber(n);
  return weekdayOf(year, month, day);
};

/** Інтервали доби, зсунуті на `delta`: `{ dayOffset, startMin, endMin }` (dayOffset −1, 0 чи +1). */
function shiftRanges(ranges: readonly DayRange[], delta: number) {
  const out: { dayOffset: number; startMin: number; endMin: number }[] = [];
  for (const r of ranges) {
    let a = r.startMin + delta;
    const b = r.endMin + delta;
    while (a < b) {
      const day = Math.floor(a / 1440);
      const end = Math.min(b, (day + 1) * 1440);
      out.push({ dayOffset: day, startMin: a - day * 1440, endMin: end - day * 1440 });
      a = end;
    }
  }
  return out;
}

const merge = (ranges: DayRange[]): DayRange[] =>
  normalizeSlots(ranges.map((r) => ({ weekday: 0 as Weekday, ...r }))).map(
    ({ startMin, endMin }) => ({ startMin, endMin }),
  );

/**
 * Особливі дні після зсуву. Особливий день замінює типовий тиждень на свою дату, тож усе, що
 * з нього «перетікає» на сусідню дату, робить і її особливою: туди йде зсунутий типовий тиждень
 * її дня тижня плюс те, що перетекло. Дати, на які нічого не перетікає, лишаються типовими.
 */
export function shiftDays(
  days: readonly Day[],
  week: { slots: readonly Slot[]; busySlots: readonly Slot[] },
  delta: number,
): Day[] {
  if (delta === 0 || days.length === 0) return days.map((d) => ({ ...d }));
  const special = new Map(days.map((d) => [toNum(d.date), d]));
  // Що показує дата `n` до зсуву: особливий день чи типовий тиждень.
  const before = (n: number) => {
    const d = special.get(n);
    if (d) return { slots: d.slots, busySlots: d.busySlots };
    const w = weekdayOfNum(n);
    const pick = (s: readonly Slot[]) =>
      s.filter((x) => x.weekday === w).map(({ startMin, endMin }) => ({ startMin, endMin }));
    return { slots: pick(week.slots), busySlots: pick(week.busySlots) };
  };
  const step = delta > 0 ? 1 : -1;
  const affected = new Set<number>();
  for (const n of special.keys()) {
    affected.add(n);
    affected.add(n + step);
  }
  const result: Day[] = [];
  for (const n of [...affected].sort((a, b) => a - b)) {
    const slots: DayRange[] = [];
    const busySlots: DayRange[] = [];
    // На дату `n` після зсуву потрапляє частина з `n` і частина з `n − step`.
    for (const src of [n, n - step]) {
      const b = before(src);
      for (const r of shiftRanges(b.slots, delta))
        if (src + r.dayOffset === n) slots.push({ startMin: r.startMin, endMin: r.endMin });
      for (const r of shiftRanges(b.busySlots, delta))
        if (src + r.dayOffset === n) busySlots.push({ startMin: r.startMin, endMin: r.endMin });
    }
    result.push({ date: toDate(n), slots: merge(slots), busySlots: merge(busySlots) });
  }
  return result;
}
