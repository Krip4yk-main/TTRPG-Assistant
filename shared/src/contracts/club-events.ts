import { z } from 'zod';
import { contactPhone, isoDate } from '../schemas/common.js';
import { dayNumber, fromDayNumber, weekdayOf, type Weekday } from '../schedule/tz.js';

/**
 * Відкриті ігротеки клубу (План 85): власник клубу створює ігротеку (разову чи з повторенням),
 * задає столи (майстер клубу, гра, місця); гравці з акаунтом записуються на стіл на конкретну
 * дату, коли місць немає — у чергу. Дати й час — за Києвом.
 */
export const CLUB_EVENT_TZ = 'Europe/Kyiv';
/** На скільки днів наперед видно дати й можна записатися. */
export const CLUB_EVENT_HORIZON_DAYS = 28;
export const CLUB_EVENT_TITLE_MAX = 120;
export const CLUB_EVENT_DESCRIPTION_MAX = 1000;
export const CLUB_EVENT_PLACE_MAX = 200;
export const CLUB_EVENT_TABLE_TITLE_MAX = 120;
export const CLUB_EVENT_TABLE_NOTE_MAX = 300;
export const CLUB_EVENT_SEATS_MAX = 50;
export const CLUB_EVENT_REPEATS = ['once', 'weekly'] as const;
export type ClubEventRepeat = (typeof CLUB_EVENT_REPEATS)[number];
export const CLUB_EVENT_SIGNUP_STATUSES = ['signed', 'queued'] as const;
export type ClubEventSignupStatus = (typeof CLUB_EVENT_SIGNUP_STATUSES)[number];

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const weekday = z.number().int().min(0).max(6);

const base = {
  title: z.string().trim().min(1).max(CLUB_EVENT_TITLE_MAX),
  description: z.string().trim().max(CLUB_EVENT_DESCRIPTION_MAX),
  place: z.string().trim().max(CLUB_EVENT_PLACE_MAX),
  startTime: z.string().regex(HHMM),
  durationMinutes: z.number().int().min(30).max(720),
  repeat: z.enum(CLUB_EVENT_REPEATS),
  /** 0 = понеділок. Лише для `weekly`. */
  weekdays: z
    .array(weekday)
    .max(7)
    .transform((d) => [...new Set(d)].sort()),
  /** Кожен 1-й … 4-й тиждень. */
  intervalWeeks: z.number().int().min(1).max(4),
  /** Для `once` — дата ігротеки; для `weekly` — з якого дня. */
  startsOn: isoDate,
  /** Останній день повторення включно; `null` — без кінця. Для `once` ігнорується. */
  endsOn: isoDate.nullable(),
};

const ruleChecks = (
  v: { repeat?: ClubEventRepeat; weekdays?: number[]; startsOn?: string; endsOn?: string | null },
  ctx: z.RefinementCtx,
) => {
  if (v.repeat === 'weekly' && v.weekdays !== undefined && v.weekdays.length === 0) {
    ctx.addIssue({ code: 'custom', path: ['weekdays'], message: 'weekly needs weekdays' });
  }
  if (v.startsOn && v.endsOn && v.endsOn < v.startsOn) {
    ctx.addIssue({ code: 'custom', path: ['endsOn'], message: 'endsOn before startsOn' });
  }
};

/** `POST /api/clubs/:id/events`. */
export const clubEventCreateSchema = z
  .object({
    ...base,
    description: base.description.default(''),
    place: base.place.default(''),
    weekdays: base.weekdays.default([]),
    intervalWeeks: base.intervalWeeks.default(1),
    endsOn: base.endsOn.default(null),
  })
  .strict()
  .superRefine(ruleChecks);
export type ClubEventCreateInput = z.input<typeof clubEventCreateSchema>;

/** `PATCH /api/club-events/:id`. */
export const clubEventPatchSchema = z
  .object({
    title: base.title.optional(),
    description: base.description.optional(),
    place: base.place.optional(),
    startTime: base.startTime.optional(),
    durationMinutes: base.durationMinutes.optional(),
    repeat: base.repeat.optional(),
    weekdays: base.weekdays.optional(),
    intervalWeeks: base.intervalWeeks.optional(),
    startsOn: base.startsOn.optional(),
    endsOn: base.endsOn.optional(),
    /** Скасувати / повернути окремий день. */
    skip: isoDate.optional(),
    unskip: isoDate.optional(),
  })
  .strict()
  .refine((v) => Object.values(v).some((x) => x !== undefined), { message: 'empty patch' })
  .superRefine(ruleChecks);
export type ClubEventPatchInput = z.input<typeof clubEventPatchSchema>;

/** `POST /api/club-events/:id/tables` і `PATCH /api/club-event-tables/:id`. */
export const clubEventTableSchema = z
  .object({
    /** Майстер столу: нікнейм чи публічний id підтвердженого майстра клубу (або власника). */
    gm: z.string().trim().min(1).max(64),
    title: z.string().trim().min(1).max(CLUB_EVENT_TABLE_TITLE_MAX),
    systemId: z.number().int().positive().nullable().default(null),
    seats: z.number().int().min(1).max(CLUB_EVENT_SEATS_MAX),
    note: z.string().trim().max(CLUB_EVENT_TABLE_NOTE_MAX).default(''),
  })
  .strict();
export type ClubEventTableInput = z.input<typeof clubEventTableSchema>;
export const clubEventTablePatchSchema = clubEventTableSchema
  .partial()
  .refine((v) => Object.values(v).some((x) => x !== undefined), { message: 'empty patch' });

/** `POST /api/club-event-tables/:id/signups`. */
/** Запис на стіл: дата й телефон для клубу (зв'язок «в разі чого»). */
export const clubEventSignupSchema = z.object({ date: isoDate, phone: contactPhone }).strict();

/** `PUT /api/club-events/:id/days/:date/came` (власник). */
export const clubEventCameSchema = z
  .object({ publicId: z.string().min(1).max(32), came: z.boolean().nullable() })
  .strict();

export interface ClubEventPersonDto {
  publicId: string;
  nickname: string | null;
  avatarUrl: string | null;
}

/** Стіл ігротеки. `taken`/`queued` — на конкретну дату (у списку власника — 0). */
export interface ClubEventTableDto {
  id: number;
  gm: ClubEventPersonDto;
  title: string;
  systemId: number | null;
  systemName: string | null;
  seats: number;
  note: string;
  taken: number;
  queued: number;
  /** Мій запис на цю дату (для того, хто ввійшов). */
  mine?: ClubEventSignupStatus;
  /** Моє місце в черзі (1 — наступний). */
  queuePosition?: number;
}

/** Ігротека для власника (`GET /api/clubs/:id/events`). */
export interface ClubEventDto {
  id: number;
  clubId: number;
  title: string;
  description: string;
  place: string;
  startTime: string;
  durationMinutes: number;
  repeat: ClubEventRepeat;
  weekdays: number[];
  intervalWeeks: number;
  startsOn: string;
  endsOn: string | null;
  skips: string[];
  tables: ClubEventTableDto[];
  /** Найближчі дати (за горизонтом). */
  upcoming: string[];
}

/** Дата ігротеки в публічному розкладі (`GET /api/events`). */
export interface ClubEventDayDto {
  eventId: number;
  date: string;
  title: string;
  description: string;
  place: string;
  startTime: string;
  durationMinutes: number;
  /** `contacts` — публічні контакти клубу (телефон, месенджер). */
  club: { id: number; name: string; city: string | null; contacts?: string };
  tables: ClubEventTableDto[];
}

/** Записи на дату для власника клубу. */
export interface ClubEventAttendanceDto {
  date: string;
  tables: {
    id: number;
    title: string;
    seats: number;
    people: {
      person: ClubEventPersonDto;
      status: ClubEventSignupStatus;
      came: boolean | null;
      /** Телефон гравця для клубу. */
      phone: string | null;
    }[];
  }[];
}

/**
 * Дати ігротеки від `from` до `to` включно (`YYYY-MM-DD`): разова — одна дата; щотижнева — дні
 * `weekdays` (0 = пн) кожного `intervalWeeks`-го тижня, рахуючи від тижня `startsOn`; без
 * `skips`, у межах `startsOn`…`endsOn`.
 */
export function clubEventDates(
  rule: {
    repeat: ClubEventRepeat;
    weekdays: number[];
    intervalWeeks: number;
    startsOn: string;
    endsOn: string | null;
  },
  from: string,
  to: string,
  skips: readonly string[] = [],
): string[] {
  const parse = (s: string) => {
    const [y, m, d] = s.split('-').map(Number) as [number, number, number];
    return dayNumber(y, m, d);
  };
  const fmt = (n: number) => {
    const { year, month, day } = fromDayNumber(n);
    return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  };
  const skip = new Set(skips);
  if (rule.repeat === 'once') {
    const d = rule.startsOn;
    return d >= from && d <= to && !skip.has(d) ? [d] : [];
  }
  const start = parse(rule.startsOn);
  const { year, month, day } = fromDayNumber(start);
  const startWeek = start - (weekdayOf(year, month, day) as number);
  const first = Math.max(start, parse(from));
  const last = Math.min(rule.endsOn ? parse(rule.endsOn) : Infinity, parse(to));
  const out: string[] = [];
  for (let n = first; n <= last; n++) {
    const p = fromDayNumber(n);
    const wd: Weekday = weekdayOf(p.year, p.month, p.day);
    if (!rule.weekdays.includes(wd)) continue;
    if (Math.floor((n - startWeek) / 7) % rule.intervalWeeks !== 0) continue;
    const date = fmt(n);
    if (!skip.has(date)) out.push(date);
  }
  return out;
}
