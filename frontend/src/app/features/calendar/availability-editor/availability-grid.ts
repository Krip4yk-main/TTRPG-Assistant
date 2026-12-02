import {
  dayNumber,
  fromDayNumber,
  normalizeSlots,
  toZoned,
  weekdayOf,
  zonedToUtc,
  type AvailabilityDto,
  type DayRange,
  type GameBusyDto,
  type Weekday,
} from '@nri/shared';

export type Slot = AvailabilityDto['slots'][number];
/** Позначка клітинки; `null` — порожня («невідомо»). */
export type Mark = 'free' | 'busy' | null;

export const DAYS = 7;
/** Клітинок на добу (по 30 хв). */
export const CELLS_PER_DAY = 48;
export const CELL_MINUTES = 30;

/** Індекс клітинки в плоскому масиві `DAYS × CELLS_PER_DAY`. */
export const cellIndex = (day: number, cell: number): number => day * CELLS_PER_DAY + cell;

/** Хвилини від півночі → `HH:MM` (1440 → `24:00`). */
export function formatMinutes(min: number): string {
  const h = Math.floor(min / 60);
  const m = min % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/** Вільні й зайняті інтервали → позначки клітинок. */
export function slotsToCells(free: readonly Slot[], busy: readonly Slot[] = []): Mark[] {
  const cells = new Array<Mark>(DAYS * CELLS_PER_DAY).fill(null);
  const put = (slots: readonly Slot[], mark: Mark) => {
    for (const s of slots) {
      const from = Math.max(0, Math.floor(s.startMin / CELL_MINUTES));
      const to = Math.min(CELLS_PER_DAY, Math.ceil(s.endMin / CELL_MINUTES));
      for (let c = from; c < to; c++) cells[cellIndex(s.weekday, c)] = mark;
    }
  };
  put(busy, 'busy');
  put(free, 'free');
  return cells;
}

/** Клітинки з позначкою `mark` → відсортовані інтервали, суміжні клітинки злиті. */
export function cellsToSlots(cells: readonly Mark[], mark: 'free' | 'busy'): Slot[] {
  const slots: Slot[] = [];
  for (let d = 0; d < DAYS; d++) {
    let start = -1;
    for (let c = 0; c <= CELLS_PER_DAY; c++) {
      const on = c < CELLS_PER_DAY && cells[cellIndex(d, c)] === mark;
      if (on && start < 0) start = c;
      if (!on && start >= 0) {
        slots.push({
          weekday: d as Weekday,
          startMin: start * CELL_MINUTES,
          endMin: c * CELL_MINUTES,
        });
        start = -1;
      }
    }
  }
  return normalizeSlots(slots);
}

/** Скільки днів зайнятості (сесії, підключений календар) накладається на тижневу сітку. */
export const GAME_BUSY_DAYS = 7;

/**
 * Вікно зайнятості: від початку сьогоднішньої доби в поясі `tz` на 7 діб уперед —
 * кожен день тижня сітки відповідає рівно одній даті.
 */
export function gameBusyWindow(now: Date, tz: string): { from: Date; to: Date } {
  const z = toZoned(now, tz);
  const start = dayNumber(z.year, z.month, z.day);
  const midnight = (n: number) => zonedToUtc({ ...fromDayNumber(n), hour: 0, minute: 0 }, tz);
  return { from: midnight(start), to: midnight(start + GAME_BUSY_DAYS) };
}

/**
 * Зайняті проміжки (сесії, події підключеного календаря) → підписи в кожній клітинці сітки в
 * поясі `tz`: «Назва, 27.11, 19:00–23:00», довші за добу — «Назва, 27.11 00:00 – 29.11 12:00».
 * Клітинка — за локальною хвилиною доби (пояси зі зсувом :45 теж). Проміжки, що вже
 * закінчились до `now`, пропускаються; довші за вікно обрізаються ним (`window`).
 */
export function gameBusyCells(
  busy: readonly Pick<GameBusyDto, 'gameTitle' | 'start' | 'end'>[],
  tz: string,
  now = Date.now(),
  window?: { from: Date; to: Date },
): string[][] {
  const out = Array.from({ length: DAYS * CELLS_PER_DAY }, () => [] as string[]);
  for (const b of busy) {
    let end = Date.parse(b.end);
    let t = Date.parse(b.start);
    if (!(end > t) || end <= now) continue;
    const label = `${b.gameTitle}, ${rangeLabel(t, end, tz)}`;
    // Без обрізання двотижнева відпустка замалювала б і дні минулого тижня сітки.
    if (window) {
      t = Math.max(t, window.from.getTime());
      end = Math.min(end, window.to.getTime());
    }
    while (t < end) {
      const z = toZoned(new Date(t), tz);
      const minute = z.hour * 60 + z.minute;
      const cell = Math.floor(minute / CELL_MINUTES);
      const labels = out[cellIndex(z.weekday, cell)]!;
      if (!labels.includes(label)) labels.push(label);
      // До наступної межі півгодини за місцевим часом.
      t += ((cell + 1) * CELL_MINUTES - minute) * 60_000 - (t % 60_000);
    }
  }
  return out;
}

/** «27.11, 19:00–23:00»; через північ — «27.11, 22:00–02:00»; довше за добу — з обома датами. */
function rangeLabel(start: number, end: number, tz: string): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const a = toZoned(new Date(start), tz);
  const b = toZoned(new Date(end), tz);
  const day = (z: typeof a) => `${pad(z.day)}.${pad(z.month)}`;
  const time = (z: typeof a) => formatMinutes(z.hour * 60 + z.minute);
  const midnight = b.hour === 0 && b.minute === 0;
  const days = dayNumber(b.year, b.month, b.day) - dayNumber(a.year, a.month, a.day);
  if (days > 1 || (days === 1 && !midnight && end - start > 86_400_000)) {
    return `${day(a)} ${time(a)} – ${day(b)} ${time(b)}`;
  }
  return `${day(a)}, ${time(a)}–${midnight && days === 1 ? '24:00' : time(b)}`;
}

/** Шаблон тижня: дні (0 = пн) і проміжок у хвилинах доби — у поясі сітки. */
export interface WeekTemplate {
  days: readonly number[];
  startMin: number;
  endMin: number;
}

/** «Будні вечори 18–22»: пн–пт 18:00–22:00. */
export const WEEKDAY_EVENINGS: WeekTemplate = {
  days: [0, 1, 2, 3, 4],
  startMin: 1080,
  endMin: 1320,
};
/** «Вихідні 12–22»: сб–нд 12:00–22:00. */
export const WEEKENDS: WeekTemplate = { days: [5, 6], startMin: 720, endMin: 1320 };

/** «Будні 9–18 зайнято»: пн–пт 09:00–18:00. */
export const WORKDAYS: WeekTemplate = { days: [0, 1, 2, 3, 4], startMin: 540, endMin: 1080 };

/**
 * Шаблон поверх клітинок: вільний перекриває зайняте (людина свідомо додає вільний час),
 * зайнятий вільного не чіпає. Решта позначок лишається.
 */
export function withTemplate(
  cells: readonly Mark[],
  t: WeekTemplate,
  mark: 'free' | 'busy' = 'free',
): Mark[] {
  const add = slotsToCells(
    t.days.map((d) => ({ weekday: d as Weekday, startMin: t.startMin, endMin: t.endMin })),
  );
  return cells.map((m, i) => (add[i] && (mark === 'free' || m !== 'free') ? mark : m));
}

// ---------- конкретні тижні (особливі дні) ----------

const pad2 = (n: number) => String(n).padStart(2, '0');

/** Номер дня → `YYYY-MM-DD`. */
export function isoOfDay(n: number): string {
  const { year, month, day } = fromDayNumber(n);
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

/** `YYYY-MM-DD` → номер дня. */
export function dayOfIso(iso: string): number {
  const [y, m, d] = iso.split('-').map(Number);
  return dayNumber(y!, m!, d!);
}

/**
 * Дати тижня `week` (1 — поточний, пн–нд) відносно сьогодні `today` (`YYYY-MM-DD` у поясі
 * календаря).
 */
export function weekDates(today: string, week: number): string[] {
  const t = dayOfIso(today);
  const [y, m, d] = today.split('-').map(Number);
  const monday = t - weekdayOf(y!, m!, d!) + (week - 1) * DAYS;
  return Array.from({ length: DAYS }, (_, i) => isoOfDay(monday + i));
}

/** Вікно зайнятості для дат тижня: від півночі першого дня до півночі після останнього. */
export function datesWindow(dates: readonly string[], tz: string): { from: Date; to: Date } {
  const midnight = (n: number) => zonedToUtc({ ...fromDayNumber(n), hour: 0, minute: 0 }, tz);
  return { from: midnight(dayOfIso(dates[0]!)), to: midnight(dayOfIso(dates.at(-1)!) + 1) };
}

/** Позначки одного дня (48 клітинок) з проміжків особливого дня. */
export function rangesToDayCells(free: readonly DayRange[], busy: readonly DayRange[]): Mark[] {
  return slotsToCells(
    free.map((r) => ({ ...r, weekday: 0 as Weekday })),
    busy.map((r) => ({ ...r, weekday: 0 as Weekday })),
  ).slice(0, CELLS_PER_DAY);
}

/** Позначки одного дня → проміжки з позначкою `mark`. */
export function dayCellsToRanges(cells: readonly Mark[], mark: 'free' | 'busy'): DayRange[] {
  const week = new Array<Mark>(DAYS * CELLS_PER_DAY).fill(null);
  cells.forEach((m, i) => (week[i] = m));
  return cellsToSlots(week, mark).map(({ startMin, endMin }) => ({ startMin, endMin }));
}
