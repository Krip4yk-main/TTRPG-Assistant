import { z } from 'zod';
import { isoDate } from '../schemas/common.js';

/**
 * Афіша партнерів (План 88): власник партнера з живою співпрацею «Афіша» додає окремі події
 * (турнір, презентація…) — назва, дата, час за Києвом, місце, посилання. Сторінка «Афіша» —
 * ці події разом з ігротеками клубів (План 85). Допис тижня в Telegram-каналі готується сам, а
 * публікує його адміністрація кнопкою.
 */
export const PARTNER_EVENT_TITLE_MAX = 120;
export const PARTNER_EVENT_DESCRIPTION_MAX = 1000;
export const PARTNER_EVENT_PLACE_MAX = 200;
export const PARTNER_EVENT_URL_MAX = 500;
/** Технічна межа майбутніх подій одного партнера (від випадкового засмічення, не квота). */
export const PARTNER_EVENTS_MAX = 100;
/** Скільки днів наперед бере допис тижня в каналі. */
export const POSTER_POST_DAYS = 7;
/** Найдовший текст повідомлення в Telegram. */
export const TELEGRAM_TEXT_MAX = 4096;

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const emptyToNull = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? null : v);

/** `POST /api/clubs/:id/poster` (власник партнера). */
export const partnerEventInputSchema = z
  .object({
    title: z.string().trim().min(1).max(PARTNER_EVENT_TITLE_MAX),
    date: isoDate,
    startTime: z.string().regex(HHMM),
    place: z.string().trim().max(PARTNER_EVENT_PLACE_MAX).default(''),
    description: z.string().trim().max(PARTNER_EVENT_DESCRIPTION_MAX).default(''),
    url: z.preprocess(
      emptyToNull,
      z
        .url({ protocol: /^https$/ })
        .max(PARTNER_EVENT_URL_MAX)
        .nullable(),
    ).default(null),
  })
  .strict();
export type PartnerEventInput = z.input<typeof partnerEventInputSchema>;

export interface PartnerEventDto {
  id: number;
  title: string;
  description: string;
  date: string;
  startTime: string;
  place: string;
  url: string | null;
}

/** `GET /api/clubs/:id/poster` (власник): чи діє «Афіша» й майбутні події. */
export interface OwnerPosterDto {
  live: boolean;
  items: PartnerEventDto[];
}

/** Рядок сторінки «Афіша»: подія партнера, дата ігротеки клубу чи конвент (План 91). */
export interface PosterItemDto {
  kind: 'partner_event' | 'open_event' | 'convention';
  /** Ідентифікатор події партнера чи ігротеки. */
  id: number;
  date: string;
  /** Порожньо в конвентів (кілька днів і слотів). */
  startTime: string;
  /** Останній день конвенту (лише в конвентів). */
  endsOn?: string;
  /** Лише в ігротек. */
  durationMinutes: number | null;
  title: string;
  description: string;
  place: string;
  /** Посилання партнера (лише в подій). */
  url: string | null;
  partner: { id: number; name: string; city: string | null };
}

/** `GET /api/poster` (публічно). */
export interface PosterDto {
  items: PosterItemDto[];
}

export const POSTER_POST_STATES = ['pending', 'posted', 'failed'] as const;
export type PosterPostState = (typeof POSTER_POST_STATES)[number];

/** `GET /api/admin/poster-post`: чернетка допису цього тижня і її стан. */
export interface PosterPostDto {
  /** Канал налаштовано на сервері. */
  channel: boolean;
  /** Понеділок тижня за Києвом. */
  week: string;
  /** Подій у дописі (0 — публікувати нічого). */
  count: number;
  text: string;
  /** `null` — ще не публікували цього тижня. */
  state: PosterPostState | null;
  postedAt: string | null;
}
