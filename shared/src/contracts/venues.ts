import { z } from 'zod';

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
}

/** `PUT /api/games/:id/venue` (майстер гри): `venueId: null` — без закладу. */
export const gameVenueInputSchema = z
  .object({
    venueId: z.number().int().positive().nullable(),
    note: z.string().trim().max(VENUE_NOTE_MAX).default(''),
  })
  .strict();
export type GameVenueInput = z.input<typeof gameVenueInputSchema>;

/** Заклад гри. `answer` (причина відхилення) і `declined` бачить лише майстер. */
export interface GameVenueDto {
  venue: VenueDto;
  status: GameVenueStatus;
  note: string;
  answer: string;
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
