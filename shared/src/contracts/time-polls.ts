import { z } from 'zod';
import { isoDate, ianaTimezone } from '../schemas/common.js';

/**
 * «Спільний час» без реєстрації (План 53): творець задає дні й години, кожен із посиланням
 * відмічає годинні клітинки, коли може. Клітинка — індекс `день × годин_на_день + година`.
 */
export const TIME_POLL_TITLE_MAX = 80;
export const TIME_POLL_NAME_MAX = 32;
export const TIME_POLL_DAYS_MAX = 28;
/** Перший день — не пізніше, ніж через стільки днів від сьогодні. */
export const TIME_POLL_AHEAD_DAYS = 60;
export const TIME_POLL_ANSWERS_MAX = 30;
/** Після останнього дня опитування живе ще стільки днів, тоді стирається. */
export const TIME_POLL_KEEP_DAYS = 30;

export const timePollCreateSchema = z
  .object({
    title: z.string().trim().min(1).max(TIME_POLL_TITLE_MAX),
    timezone: ianaTimezone,
    startDate: isoDate,
    days: z.number().int().min(1).max(TIME_POLL_DAYS_MAX),
    /** Години доби: з `fromHour` до `toHour` (не включно), щонайменше одна. */
    fromHour: z.number().int().min(0).max(23),
    toHour: z.number().int().min(1).max(24),
  })
  .strict()
  .refine((v) => v.toHour > v.fromHour, {
    message: 'toHour must be after fromHour',
    path: ['toHour'],
  });
export type TimePollCreateInput = z.input<typeof timePollCreateSchema>;

export const timePollAnswerSchema = z
  .object({
    name: z.string().trim().min(1).max(TIME_POLL_NAME_MAX),
    cells: z
      .array(
        z
          .number()
          .int()
          .min(0)
          .max(TIME_POLL_DAYS_MAX * 24 - 1),
      )
      .max(TIME_POLL_DAYS_MAX * 24),
    /** Ключ правки своєї відповіді (для `PUT`/`DELETE`) або ключ керування творця (`DELETE`). */
    key: z.string().min(16).max(64).optional(),
  })
  .strict();
export type TimePollAnswerInput = z.input<typeof timePollAnswerSchema>;

export const timePollKeySchema = z.object({ key: z.string().min(16).max(64) }).strict();

/** Відповідь `POST /api/time-polls`: посилання й ключ керування (лише творцю, раз). */
export interface TimePollCreatedDto {
  token: string;
  adminKey: string;
}

export interface TimePollAnswerDto {
  id: number;
  name: string;
  cells: number[];
}

/** `GET /api/time-polls/:token`. */
export interface TimePollDto {
  token: string;
  title: string;
  timezone: string;
  startDate: string;
  days: number;
  fromHour: number;
  toHour: number;
  answers: TimePollAnswerDto[];
  /** Коли стирається (ISO UTC). */
  expiresAt: string;
}

/** `POST /api/time-polls/:token/answers`: id і ключ правки (зберігає браузер). */
export interface TimePollAnswerCreatedDto {
  id: number;
  key: string;
}

/** Годин у дні опитування. */
export const timePollHours = (p: Pick<TimePollDto, 'fromHour' | 'toHour'>): number =>
  p.toHour - p.fromHour;

/** Найкращі години: більше людей — вище, при рівності — раніша. */
export function bestTimePollCells(
  p: Pick<TimePollDto, 'answers' | 'days' | 'fromHour' | 'toHour'>,
  limit = 3,
): { cell: number; names: string[] }[] {
  const total = p.days * timePollHours(p);
  const names = Array.from({ length: total }, () => [] as string[]);
  for (const a of p.answers)
    for (const c of new Set(a.cells)) if (c < total) names[c]!.push(a.name);
  return names
    .map((n, cell) => ({ cell, names: n }))
    .filter((x) => x.names.length > 0)
    .sort((a, b) => b.names.length - a.names.length || a.cell - b.cell)
    .slice(0, limit);
}
