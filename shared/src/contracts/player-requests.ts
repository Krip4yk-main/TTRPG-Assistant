import { z } from 'zod';
import {
  GAME_FORMATS,
  GAME_KINDS,
  GAME_LANGUAGES,
  type GameFormat,
  type GameGmDto,
  type GameKind,
  type GameLanguage,
  type GameStatus,
} from './games.js';

export const PLAYER_REQUEST_DAYS = 30;
export const PLAYER_REQUEST_ABOUT_MAX = 500;
export const PLAYER_REQUEST_LIST_MAX = 10;
/** Скільки запрошень майстер може надіслати за добу. */
export const INVITES_PER_DAY = 20;
/** До цього віку місто в запиті іншим не показується. */
export const PLAYER_REQUEST_CITY_AGE = 18;

const ids = z
  .array(z.number().int().positive())
  .max(PLAYER_REQUEST_LIST_MAX)
  .transform((v) => [...new Set(v)]);

/** `PUT /api/me/looking`: `null` — байдуже. */
export const playerRequestInputSchema = z
  .object({
    systemIds: ids,
    genreIds: ids,
    /** «Не хочу грати в…» (План 59); старий клієнт без них — порожньо. */
    excludeSystemIds: ids.default([]),
    excludeGenreIds: ids.default([]),
    format: z.enum(GAME_FORMATS).nullable(),
    city: z
      .string()
      .trim()
      .max(80)
      .nullable()
      .transform((c) => c || null),
    kind: z.enum(GAME_KINDS).nullable(),
    language: z.enum(GAME_LANGUAGES).nullable(),
    freeOnly: z.boolean(),
    about: z.string().trim().max(PLAYER_REQUEST_ABOUT_MAX),
  })
  .strict();
export type PlayerRequestInput = z.output<typeof playerRequestInputSchema>;

export type InviteStatus = 'pending' | 'accepted' | 'declined';

export interface GameInviteDto {
  gameId: number;
  title: string;
  gm: GameGmDto;
  status: InviteStatus;
  createdAt: string;
  /** Гра ще приймає заявки. */
  open: boolean;
  gameStatus: GameStatus;
}

/** `GET /api/me/looking`. */
export interface MyPlayerRequestDto {
  request: PlayerRequestInput | null;
  /** `expired` — строк минув, у списку немає. */
  status: 'none' | 'active' | 'paused' | 'expired';
  expiresAt: string | null;
  /** Новіші першими. */
  invites: GameInviteDto[];
}

/**
 * Чи збігається бажання з грою; `null` — людині байдуже. Система чи жанр гри серед «не хочу» —
 * `false`; лише «не хочу» (без «хочу») і гра не з них — `null`.
 */
export interface PlayerMatch {
  system: boolean | null;
  genre: boolean | null;
  format: boolean | null;
  kind: boolean | null;
  language: boolean | null;
  price: boolean | null;
  /** За календарем людини, без подробиць; `unknown` — не позначено. */
  time: 'yes' | 'part' | 'no' | 'unknown';
}

export interface PlayerCandidateDto {
  player: GameGmDto;
  systemIds: number[];
  genreIds: number[];
  excludeSystemIds: number[];
  excludeGenreIds: number[];
  format: GameFormat | null;
  city: string | null;
  kind: GameKind | null;
  language: GameLanguage | null;
  freeOnly: boolean;
  about: string;
  match: PlayerMatch;
  /** Запрошення на вибрану гру, якщо вже було. */
  invite: InviteStatus | null;
}

/** `GET /api/players?gameId=`: лише майстрові з відкритим набором. */
export interface PlayersDto {
  /** Його ігри, що набирають. */
  games: { id: number; title: string }[];
  gameId: number | null;
  /** Найкращі збіги першими. */
  players: PlayerCandidateDto[];
  /** Скільки ще запрошень можна сьогодні. */
  invitesLeft: number;
}

/** `GET /api/games/:id/invite` — моє запрошення на цю гру. */
export interface MyInviteDto {
  invite: InviteStatus | null;
}
