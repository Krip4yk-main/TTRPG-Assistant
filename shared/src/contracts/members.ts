import { z } from 'zod';
import type { GameDto } from './games.js';

/** `co_gm` — співмайстер (План 70): один на гру, права лише на розклад. */
export const MEMBER_ROLES = ['player', 'co_gm'] as const;
export type MemberRole = (typeof MEMBER_ROLES)[number];

/**
 * Чому членство завершилось (`left_at` встановлено); `account_deleted` — видалення акаунта;
 * `banned_by_admin` — глобальний бан адміністрацією (не плутати з `banned` — бан майстром у грі).
 */
export const MEMBER_LEFT_REASONS = [
  'left',
  'kicked',
  'banned',
  'account_deleted',
  'banned_by_admin',
] as const;
export type MemberLeftReason = (typeof MEMBER_LEFT_REASONS)[number];

export const LEAVE_NOTE_MIN = 10;
export const LEAVE_NOTE_MAX = 2000;

/**
 * Тіло `POST /api/games/:id/leave`. Порожнє «для адміністрації» заповнюється
 * текстом «для майстра» (рішення власника).
 */
export const leaveGameInputSchema = z
  .object({
    noteForGm: z.string().trim().min(LEAVE_NOTE_MIN).max(LEAVE_NOTE_MAX),
    noteForAdmin: z.string().trim().max(LEAVE_NOTE_MAX).nullish(),
  })
  .strict()
  .transform((v) => ({ noteForGm: v.noteForGm, noteForAdmin: v.noteForAdmin || v.noteForGm }));
export type LeaveGameInput = z.input<typeof leaveGameInputSchema>;

/** Учасник гри (`GET /api/games/:id/members`). */
export interface MemberDto {
  publicId: string;
  nickname: string | null;
  avatarUrl: string | null;
  joinedAt: string;
  /** Співмайстер гри (План 70; видно всім, хто бачить склад); інакше поля немає. */
  coGm?: true;
  /**
   * Лише майстру: новий гравець посеред гри — підказка «Розкажіть, що було раніше» до «Готово»
   * (План 69); інакше поля немає.
   */
  briefingDue?: true;
}

/** Скільки останніх пояснень віддає `GET /api/games/:id/members/left`. */
export const LEFT_MEMBERS_LIMIT = 50;

/**
 * Хто вийшов із гри сам (`GET /api/games/:id/members/left`, лише майстру цієї гри). Один запис —
 * один вихід. Пояснення для адміністрації тут немає й бути не може.
 */
export interface LeftMemberDto {
  /** Id членства (ключ списку). */
  id: number;
  publicId: string;
  nickname: string | null;
  avatarUrl: string | null;
  leftAt: string;
  /** Пояснення для майстра. */
  note: string;
  /** Людина знову в складі гри. */
  returned: boolean;
}

/** Найбільше людей у власному списку блокувань; далі — 409 `BLOCKLIST_FULL`. */
export const BLOCKLIST_MAX = 1000;

/** Запис власного списку блокувань (`GET /api/me/blacklist`; у видаленого ні ніка, ні аватара). */
export interface BlacklistEntryDto {
  publicId: string;
  nickname: string | null;
  avatarUrl: string | null;
  createdAt: string;
}

/** Заблокований у грі (`GET /api/games/:id/bans`, лише майстру цієї гри). */
export type GameBanDto = BlacklistEntryDto;

/** Попередження у відповіді на `POST /api/games/:id/start`. */
export const START_WARNINGS = ['BELOW_MIN_PLAYERS'] as const;
export type StartWarning = (typeof START_WARNINGS)[number];

/** Відповідь `POST /api/games/:id/{publish,start,finish,cancel}`: гра майстра + попередження. */
export type GameTransitionDto = GameDto & { warning?: StartWarning };

/** Тіло `POST /api/games/:id/members/:publicId/co-gm` (План 70): призначити чи зняти співмайстра. */
export const coGmInputSchema = z.object({ on: z.boolean() }).strict();
export type CoGmInput = z.input<typeof coGmInputSchema>;
