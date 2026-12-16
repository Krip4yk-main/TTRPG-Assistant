import { z } from 'zod';
import { isoDate } from '../schemas/common.js';

/**
 * Конвенти (План 91, база): власник партнера з живою співпрацею «Конвент» створює захід на
 * 1–7 днів, зали й слоти (день, час за Києвом, гра, майстер, місця). Гравці з акаунтом
 * записуються до дедлайну; перетини в часі заборонені; немає місць — черга.
 */
export const CONVENTION_DAYS_MAX = 7;
export const CONVENTION_TITLE_MAX = 120;
export const CONVENTION_DESCRIPTION_MAX = 2000;
export const CONVENTION_ROOM_MAX = 80;
export const CONVENTION_ROOMS_MAX = 50;
export const CONVENTION_SLOTS_MAX = 500;
export const CONVENTION_SEATS_MAX = 100;

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const END = /^(([01]\d|2[0-3]):[0-5]\d|24:00)$/;
const emptyToNull = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? null : v);

const base = {
  title: z.string().trim().min(1).max(CONVENTION_TITLE_MAX),
  description: z.string().trim().max(CONVENTION_DESCRIPTION_MAX),
  city: z.string().trim().max(80),
  address: z.string().trim().max(200),
  startsOn: isoDate,
  endsOn: isoDate,
  /** Дедлайн запису (ISO UTC); `null` — до початку слоту. */
  signupUntil: z.preprocess(emptyToNull, z.iso.datetime({ offset: true }).nullable()),
  /** Найбільше записів (і черг) на людину; `null` — без обмеження. */
  maxSignups: z.number().int().min(1).max(100).nullable(),
};

/** `POST /api/clubs/:id/conventions` (власник). */
export const conventionCreateSchema = z
  .object({
    ...base,
    description: base.description.default(''),
    city: base.city.default(''),
    address: base.address.default(''),
    signupUntil: base.signupUntil.default(null),
    maxSignups: base.maxSignups.default(null),
  })
  .strict();
export type ConventionCreateInput = z.input<typeof conventionCreateSchema>;

/** `PATCH /api/conventions/:id` (власник): дати не змінюються (слоти вже прив'язані до днів). */
export const conventionPatchSchema = z
  .object({
    title: base.title.optional(),
    description: base.description.optional(),
    city: base.city.optional(),
    address: base.address.optional(),
    signupUntil: base.signupUntil.optional(),
    maxSignups: base.maxSignups.optional(),
  })
  .strict();
export type ConventionPatchInput = z.input<typeof conventionPatchSchema>;

export const conventionRoomSchema = z
  .object({ name: z.string().trim().min(1).max(CONVENTION_ROOM_MAX) })
  .strict();

/** `POST /api/conventions/:id/slots` (власник). Майстер — нікнейм чи публічний id (необов'язково). */
export const conventionSlotSchema = z
  .object({
    roomId: z.number().int().positive(),
    day: isoDate,
    startTime: z.string().regex(HHMM),
    endTime: z.string().regex(END),
    title: z.string().trim().min(1).max(CONVENTION_TITLE_MAX),
    gm: z.preprocess(emptyToNull, z.string().trim().min(1).max(64).nullable()).default(null),
    seats: z.number().int().min(1).max(CONVENTION_SEATS_MAX),
    note: z.string().trim().max(300).default(''),
  })
  .strict();
export type ConventionSlotInput = z.input<typeof conventionSlotSchema>;

/** `PATCH /api/convention-slots/:id` (власник): час, зал і день не змінюються. */
export const conventionSlotPatchSchema = z
  .object({
    title: z.string().trim().min(1).max(CONVENTION_TITLE_MAX).optional(),
    seats: z.number().int().min(1).max(CONVENTION_SEATS_MAX).optional(),
    note: z.string().trim().max(300).optional(),
  })
  .strict();

export interface ConventionRoomDto {
  id: number;
  name: string;
}

export interface ConventionSlotDto {
  id: number;
  roomId: number;
  day: string;
  startTime: string;
  endTime: string;
  title: string;
  gm: { publicId: string; nickname: string | null } | null;
  seats: number;
  note: string;
  taken: number;
  queued: number;
  /** Запис того, хто дивиться: `signed`, номер у черзі чи `null`. */
  mine: { status: 'signed' } | { status: 'queued'; position: number } | null;
}

export interface ConventionDto {
  id: number;
  partner: { id: number; name: string; contacts: string };
  title: string;
  description: string;
  city: string;
  address: string;
  startsOn: string;
  endsOn: string;
  signupUntil: string | null;
  maxSignups: number | null;
  /** Запис ще відкритий (дедлайн не минув і захід не скінчився). */
  signupOpen: boolean;
  rooms: ConventionRoomDto[];
  slots: ConventionSlotDto[];
  /** Той, хто дивиться, — організатор. */
  manage: boolean;
}

/** `GET /api/clubs/:id/conventions` (власник). */
export interface OwnerConventionsDto {
  live: boolean;
  items: { id: number; title: string; startsOn: string; endsOn: string }[];
}

/** `GET /api/conventions/:id/sheets?day=` (організатор): аркуші слотів дня для друку. */
export interface ConventionSheetsDto {
  convention: { id: number; title: string };
  day: string;
  slots: (Omit<ConventionSlotDto, 'mine' | 'taken' | 'queued'> & {
    room: string;
    players: { publicId: string; nickname: string | null }[];
    queue: { publicId: string; nickname: string | null }[];
  })[];
}
