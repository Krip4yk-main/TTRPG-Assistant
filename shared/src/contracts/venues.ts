import { z } from 'zod';
import { contactPhone } from '../schemas/common.js';
import { isoDate as isoDateField } from '../schemas/common.js';

/**
 * Заклади (План 86): власник закладу (призначає адмінка) веде дані закладу; майстер офлайн-гри
 * того самого міста обирає заклад для гри — це запит, заклад підтверджує чи відхиляє стіл.
 */
export const VENUE_ADDRESS_MAX = 200;
export const VENUE_HOURS_MAX = 300;
export const VENUE_CONDITIONS_MAX = 1000;
export const VENUE_NOTE_MAX = 300;
export const VENUE_TABLES_MAX = 200;
/** Дані старші — «перевірте в закладі». */
export const VENUE_STALE_DAYS = 30;
/** Дані старші — заклад зникає з вибору. */
export const VENUE_HIDDEN_DAYS = 90;
export const GAME_VENUE_STATUSES = ['requested', 'confirmed', 'declined'] as const;
export type GameVenueStatus = (typeof GAME_VENUE_STATUSES)[number];

/** `PUT /api/clubs/:id/venue` (власник закладу). */
export const venueInputSchema = z
  .object({
    address: z.string().trim().min(1).max(VENUE_ADDRESS_MAX),
    hours: z.string().trim().max(VENUE_HOURS_MAX).default(''),
    conditions: z.string().trim().max(VENUE_CONDITIONS_MAX).default(''),
    tablesCount: z.number().int().min(0).max(VENUE_TABLES_MAX).default(0),
  })
  .strict();
export type VenueInput = z.input<typeof venueInputSchema>;

/** Заклад (для власника, вибору у формі гри й сторінки гри). */
export interface VenueDto {
  id: number;
  name: string;
  city: string | null;
  address: string;
  hours: string;
  conditions: string;
  tablesCount: number;
  /** Коли дані востаннє оновлено чи підтверджено (ISO). */
  dataUpdatedAt: string;
  /** Дані давні — «перевірте в закладі». */
  stale: boolean;
  /** Чинні тихі години (План 87). */
  quiet: QuietWindowDto[];
  /** Публічні контакти закладу. */
  contacts: string;
}

/** `PUT /api/games/:id/venue` (майстер гри): `venueId: null` — без закладу. */
export const gameVenueInputSchema = z
  .object({
    venueId: z.number().int().positive().nullable(),
    note: z.string().trim().max(VENUE_NOTE_MAX).default(''),
    /** Телефон майстра для закладу — обов'язковий у запиті столу. */
    phone: contactPhone.nullable().default(null),
  })
  .strict()
  .refine((v) => v.venueId === null || v.phone !== null, {
    message: 'phone required',
    path: ['phone'],
  });
export type GameVenueInput = z.input<typeof gameVenueInputSchema>;

/** Заклад гри. `answer` (причина відхилення) і `declined` бачить лише майстер. */
export interface GameVenueDto {
  venue: VenueDto;
  status: GameVenueStatus;
  note: string;
  answer: string;
  /** Телефон із запиту — лише майстру гри. */
  phone?: string | null;
}

/** `GET /api/games/:id/venue` (майстер гри): обране й з чого обирати. */
export interface GameVenueChoiceDto {
  current: GameVenueDto | null;
  options: VenueDto[];
}

/** Запит столу для власника закладу. */
export interface VenueRequestDto {
  gameId: number;
  gameTitle: string;
  /** Чернетку власник відкрити не може — без посилання. */
  draft: boolean;
  gm: { publicId: string; nickname: string | null };
  /** Найближча сесія (ISO), якщо є. */
  nextSessionAt: string | null;
  status: GameVenueStatus;
  note: string;
  answer: string;
  /** Телефон майстра для зв'язку. */
  phone: string | null;
  requestedAt: string;
}

/** `GET /api/clubs/:id/venue` (власник). */
export interface OwnedVenueDto {
  /** `null` — дані ще не заповнено. */
  venue: VenueDto | null;
  live: boolean;
  requests: VenueRequestDto[];
}

/** `POST /api/clubs/:id/venue/requests/:gameId` (власник): підтвердити чи відхилити стіл. */
export const venueAnswerSchema = z
  .object({
    confirm: z.boolean(),
    answer: z.string().trim().max(VENUE_NOTE_MAX).default(''),
  })
  .strict();

// ---- План 87: тихі години закладу ----

export const QUIET_OFFER_MAX = 200;
/** Скільки вікон тихих годин може мати заклад. */
export const QUIET_WINDOWS_MAX = 30;
/** Скільки варіантів часу можна перевірити одним запитом. */
export const VENUE_OFFER_SLOTS_MAX = 60;
/** Скільки пропозицій видно одразу; решта — під «ще N». */
export const VENUE_OFFERS_SHOWN = 2;

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const toMin = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));

/** `POST /api/clubs/:id/venue/quiet` (власник закладу): вікно тихих годин за Києвом. */
export const quietWindowInputSchema = z
  .object({
    /** 0 = понеділок. */
    weekday: z.number().int().min(0).max(6),
    start: hhmm,
    /** Не пізніше 24:00 того ж дня («00:00» — до кінця дня). */
    end: z.union([hhmm, z.literal('24:00')]),
    offer: z.string().trim().min(1).max(QUIET_OFFER_MAX),
    /** Останній день дії; `null` — безстроково. */
    until: z.preprocess((v) => (v === '' ? null : v), isoDateField.nullable()).default(null),
  })
  .strict()
  .refine((v) => (v.end === '00:00' ? 1440 : toMin(v.end)) > toMin(v.start), {
    message: 'end before start',
    path: ['end'],
  });
export type QuietWindowInput = z.input<typeof quietWindowInputSchema>;

/** Вікно тихих годин. */
export interface QuietWindowDto {
  id: number;
  weekday: number;
  start: string;
  end: string;
  offer: string;
  until: string | null;
}

/** Пропозиція закладу біля варіанта часу. */
export interface VenueOfferDto {
  venueId: number;
  name: string;
  address: string;
  offer: string;
  weekday: number;
  start: string;
  end: string;
}

/** `POST /api/games/:id/venue-offers` {starts}: пропозиції для кожного варіанта часу. */
export const venueOffersQuerySchema = z
  .object({ starts: z.array(z.iso.datetime({ offset: true })).max(VENUE_OFFER_SLOTS_MAX) })
  .strict();

export interface VenueOffersDto {
  /** Майстер сховав пропозиції для гри (тоді `items` порожні для всіх, крім майстра). */
  hidden: boolean;
  canHide: boolean;
  items: { start: string; offers: VenueOfferDto[] }[];
}

/** `PUT /api/games/:id/venue-offers` {hidden} — майстер ховає чи повертає пропозиції. */
export const venueOffersVisibilitySchema = z.object({ hidden: z.boolean() }).strict();
