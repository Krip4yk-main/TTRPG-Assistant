import { z } from 'zod';
import type { Weekday } from '../schedule/tz.js';
import { ianaTimezone, isoDate } from '../schemas/common.js';

/**
 * Тижнева доступність гравця: вільні й зайняті інтервали (кроком 30 хв) і разові зайняті дати.
 * Непозначений час — «невідомо». Вільне й зайняте не перетинаються.
 * Слоти — «настінний» час у поясі акаунта (R5): зміна поясу в налаштуваннях акаунта
 * слоти не перераховує (вт 19:00–23:00 лишається вт 19:00–23:00 у новому поясі).
 */
export interface AvailabilityDto {
  /**
   * У відповідях `/api/me/availability` — пояс акаунта (`users.timezone`), лише для читання:
   * `PUT` його ігнорує, змінюється він через `PATCH /api/me/timezone`. У довільному
   * календарі пошуку (`calendar.custom`) — пояс, у якому задано слоти.
   */
  timezone: string;
  /** `0 ≤ startMin < endMin ≤ 1440`, кратні 30. */
  slots: { weekday: Weekday; startMin: number; endMin: number }[];
  /** Зайняті інтервали тижня; сервер віддає завжди, відсутнє — `[]` (старі збережені пошуки). */
  busySlots?: { weekday: Weekday; startMin: number; endMin: number }[];
  /** `YYYY-MM-DD` у поясі гравця. */
  busyDates: string[];
  /** Лише відповіді `/api/me/availability`: підключено календар, і він оновлюється. */
  imported?: boolean;
}

const minuteOfDay = z.number().int().min(0).max(1440).multipleOf(30);

const slotSchema = z
  .object({
    weekday: z.number().int().min(0).max(6),
    startMin: minuteOfDay,
    endMin: minuteOfDay,
  })
  .refine((s) => s.startMin < s.endMin, 'startMin must be < endMin');

type Slot = AvailabilityDto['slots'][number];

/** Сортує за (weekday, startMin) і зливає суміжні інтервали (`a.end === b.start`). */
export function normalizeSlots(slots: readonly Slot[]): Slot[] {
  const sorted = [...slots].sort((a, b) => a.weekday - b.weekday || a.startMin - b.startMin);
  const out: Slot[] = [];
  for (const s of sorted) {
    const last = out.at(-1);
    if (last && last.weekday === s.weekday && last.endMin >= s.startMin) {
      last.endMin = Math.max(last.endMin, s.endMin);
    } else {
      out.push({ ...s });
    }
  }
  return out;
}

const slotsField = z.array(slotSchema).max(7 * 48);
const busyDatesField = z.array(isoDate).max(366);

/** `from` без часу, накритого `cut` (результат нормалізовано). */
export function subtractSlots(from: readonly Slot[], cut: readonly Slot[]): Slot[] {
  let rest = normalizeSlots(from);
  for (const c of cut) {
    rest = rest.flatMap((s) => {
      if (s.weekday !== c.weekday || c.endMin <= s.startMin || s.endMin <= c.startMin) return [s];
      const out: Slot[] = [];
      if (s.startMin < c.startMin) out.push({ ...s, endMin: c.startMin });
      if (c.endMin < s.endMin) out.push({ ...s, startMin: c.endMin });
      return out;
    });
  }
  return rest;
}

/** Перевірка перетинів інтервалів одного дня — в межах виду й між вільними та зайнятими. */
function noOverlaps(
  v: { slots: readonly Slot[]; busySlots?: readonly Slot[] },
  ctx: z.RefinementCtx,
): void {
  const sorted = [...v.slots, ...(v.busySlots ?? [])].sort(
    (a, b) => a.weekday - b.weekday || a.startMin - b.startMin,
  );
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1]!;
    const cur = sorted[i]!;
    if (prev.weekday === cur.weekday && cur.startMin < prev.endMin) {
      ctx.addIssue({ code: 'custom', path: ['slots'], message: 'Overlapping intervals' });
      return;
    }
  }
}

interface RawCalendar {
  slots: Slot[];
  busySlots?: Slot[];
  busyDates: string[];
}

const normalized = (v: RawCalendar) => ({
  slots: normalizeSlots(v.slots),
  ...(v.busySlots === undefined ? {} : { busySlots: normalizeSlots(v.busySlots) }),
  busyDates: [...new Set(v.busyDates)].sort(),
});

/**
 * Календар разом із поясом (довільний календар пошуку, `calendar.custom`): перевіряє
 * кратність і перетини, сортує й зливає суміжні.
 */
export const availabilityInputSchema = z
  .object({
    timezone: ianaTimezone,
    slots: slotsField,
    busySlots: slotsField.optional(),
    busyDates: busyDatesField,
  })
  .superRefine((v, ctx) => noOverlaps(v as RawCalendar, ctx))
  .transform((v): AvailabilityDto => ({
    timezone: v.timezone,
    ...normalized(v as RawCalendar),
  }));

export type AvailabilityInput = z.input<typeof availabilityInputSchema>;

/**
 * Вхід `PUT /api/me/availability`: вільні й зайняті інтервали та зайняті дати. Без `busySlots`
 * (старий клієнт) зайняті інтервали лишаються, окрім накритих новими вільними. Пояс — завжди
 * пояс акаунта; передане поле `timezone` (як у `AvailabilityDto`) ігнорується й не змінює `users.timezone`.
 */
export const availabilityUpdateSchema = z
  .object({ slots: slotsField, busySlots: slotsField.optional(), busyDates: busyDatesField })
  .superRefine((v, ctx) => noOverlaps(v as RawCalendar, ctx))
  .transform((v) => normalized(v as RawCalendar));

export type AvailabilityUpdateInput = z.input<typeof availabilityUpdateSchema>;
export type AvailabilityUpdate = z.output<typeof availabilityUpdateSchema>;

// ---------- автозайнятість від ігор ----------

/** `GET/PATCH /api/me/settings`. */
export interface CalendarSettingsDto {
  /**
   * Сесії ігор, де користувач майстер або активний учасник, автоматично займають час у
   * календарі. Вимкнено — лише ігри, додані вручну («Додати в мій календар»).
   */
  calendarAutoBusy: boolean;
}

export const calendarSettingsPatchSchema = z.object({ calendarAutoBusy: z.boolean() }).strict();
export type CalendarSettingsPatch = z.output<typeof calendarSettingsPatchSchema>;

/** `GET /api/me/calendar/pinned-games` — ігри, додані в календар вручну. */
export interface PinnedGamesDto {
  gameIds: number[];
}

/**
 * Зайнятий час від гри (`GET /api/me/calendar/game-busy`). Миті — ISO UTC; фронтенд
 * показує їх у поясі акаунта. `sessionId` — `null` для слоту правила, сесію якого ще не
 * матеріалізовано (далі за вікно матеріалізації).
 */
export interface GameBusyDto {
  gameId: number;
  gameTitle: string;
  sessionId: number | null;
  start: string;
  end: string;
}

/**
 * Зайнятий проміжок із підключеного календаря (`GET /api/me/calendar/import-busy`, той самий
 * query, що в `game-busy`): лише час, без назв і описів. Миті — ISO UTC.
 */
export interface ImportBusyDto {
  start: string;
  end: string;
}

/** Найбільший проміжок одного запиту зайнятості. */
export const GAME_BUSY_MAX_SPAN_DAYS = 93;

/** Query `GET /api/me/calendar/game-busy?from&to`: `[from, to)`, ISO-миті, ≤ 93 діб. */
export const gameBusyQuerySchema = z
  .object({ from: z.iso.datetime({ offset: true }), to: z.iso.datetime({ offset: true }) })
  .transform((v) => ({ from: new Date(v.from), to: new Date(v.to) }))
  .refine((v) => v.from < v.to, { message: 'from must be < to', path: ['to'] })
  .refine((v) => v.to.getTime() - v.from.getTime() <= GAME_BUSY_MAX_SPAN_DAYS * 86_400_000, {
    message: 'range too long',
    path: ['to'],
  });
