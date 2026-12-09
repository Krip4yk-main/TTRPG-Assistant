import type { ThemeId } from './theme.js';
import { z } from 'zod';
import type { ProfileAchievementsDto } from './achievements.js';
import type { GameCardDto, RestrictedGameDto } from './games.js';
import type { UserRatingsDto } from './ratings.js';
import type { UserStatus } from './me.js';

export const EXPERIENCE_LEVELS = ['none', 'beginner', 'intermediate', 'veteran'] as const;
export type ExperienceLevel = (typeof EXPERIENCE_LEVELS)[number];

export const PREFERRED_FORMATS = ['online', 'offline'] as const;
export type PreferredFormat = (typeof PREFERRED_FORMATS)[number];

/** Поля профілю, які можна приховати. Відсутній ключ = видимо. */
export const PROFILE_PRIVACY_KEYS = [
  'bio',
  'city',
  'favoriteSystems',
  'preferredFormats',
  'experience',
] as const;
export type ProfilePrivacyKey = (typeof PROFILE_PRIVACY_KEYS)[number];
export type ProfilePrivacy = Record<ProfilePrivacyKey, boolean>;

/** Власний повний профіль (`GET/PATCH /api/me/profile`). `privacy` — з розкритими значеннями. */
export interface ProfileDto {
  bio: string | null;
  city: string | null;
  favoriteSystemIds: number[];
  preferredFormats: PreferredFormat[];
  experience: ExperienceLevel | null;
  /** Майстер «Радий новачкам» (План 69): позначка в профілі, на сторінці гри й фільтр пошуку. */
  welcomesNewcomers: boolean;
  /** `true` = поле видиме іншим. */
  privacy: ProfilePrivacy;
}

/** Часткове оновлення: передані поля змінюються, privacy зливається по ключах. */
export const profileInputSchema = z
  .object({
    bio: z.string().trim().max(1000).nullable(),
    city: z.string().trim().max(80).nullable(),
    favoriteSystemIds: z
      .array(z.number().int().positive())
      .max(10)
      .transform((ids) => [...new Set(ids)]),
    preferredFormats: z
      .array(z.enum(PREFERRED_FORMATS))
      .max(2)
      .transform((f) => [...new Set(f)]),
    experience: z.enum(EXPERIENCE_LEVELS).nullable(),
    welcomesNewcomers: z.boolean(),
    privacy: z
      .object(
        Object.fromEntries(PROFILE_PRIVACY_KEYS.map((k) => [k, z.boolean().optional()])) as Record<
          ProfilePrivacyKey,
          z.ZodOptional<z.ZodBoolean>
        >,
      )
      .strict(),
  })
  .partial()
  .strict()
  .transform((v) => ({
    ...v,
    bio: v.bio === '' ? null : v.bio,
    city: v.city === '' ? null : v.city,
  }));

export type ProfileInput = z.input<typeof profileInputSchema>;

/**
 * Публічний профіль (`GET /api/users/:publicId`). Приховані поля відсутні в JSON.
 * Видалений користувач — лише `{ publicId, status: 'deleted', ratings }` (рейтинги — `null`).
 */
export interface PublicProfileDto {
  publicId: string;
  status: UserStatus;
  /** Акаунт глобально заблоковано адміністрацією (позначка «Акаунт заблоковано»); інакше поля немає. */
  blocked?: true;
  /** Глядач сам заблокував цю людину (лише йому; зворотного — «вас заблоковано» — немає). */
  blockedByMe?: true;
  /** Глядач може поскаржитись на цю людину (є спільна історія); гостю й собі — поля немає. */
  canComplain?: boolean;
  /** Дизайн, у якому людина показує свій профіль; не обрано чи вимкнено — поля немає. */
  design?: ThemeId;
  nickname?: string | null;
  avatarUrl?: string | null;
  bio?: string;
  city?: string;
  favoriteSystemIds?: number[];
  preferredFormats?: PreferredFormat[];
  experience?: ExperienceLevel;
  /** Майстер радий новачкам (завжди публічно); інакше поля немає. */
  welcomesNewcomers?: true;
  /**
   * Опубліковані ігри у статусах recruiting|started|finished|cancelled (без чернеток;
   * скасована неопублікована гра не показується). Гра 16+/18+/21+,
   * якої глядач не проходить за віком, — у вигляді `RestrictedGameDto`.
   */
  gamesAsGm?: (GameCardDto | RestrictedGameDto)[];
  /** Ігри, де користувач — учасник (`game_members`); ті самі правила. */
  gamesAsPlayer?: (GameCardDto | RestrictedGameDto)[];
  /**
   * Списки вище — перша сторінка (`PROFILE_GAMES_PAGE`, План 77); `true` — є ще, далі
   * `GET /api/users/:publicId/games?role=gm|player&offset=`.
   */
  gamesAsGmMore?: true;
  gamesAsPlayerMore?: true;
  /**
   * id ігор зі списків вище, які власник сховав із профілю. Є лише у відповіді самому власникові
   * й персоналу (`moderator`/`admin`/`owner`); решті глядачів і гостям такої гри немає в списках,
   * а самого поля — у JSON.
   */
  hiddenGameIds?: number[];
  /** Ачівки; сховано від глядача, видалений чи старий сервер — поля немає. */
  achievements?: ProfileAchievementsDto;
  /** Опубліковані рейтинги (лише зрізи пачок); видалений користувач — усі `null`. */
  ratings: UserRatingsDto;
}

/** Ігор у профілі за раз (перша сторінка в самому профілі, далі — довантаження). */
export const PROFILE_GAMES_PAGE = 12;

export const PROFILE_GAME_ROLES = ['gm', 'player'] as const;
export type ProfileGameRole = (typeof PROFILE_GAME_ROLES)[number];

export const profileGamesQuerySchema = z.object({
  role: z.enum(PROFILE_GAME_ROLES),
  offset: z.coerce.number().int().min(1).max(100_000),
});

/** `GET /api/users/:publicId/games?role=&offset=`: наступна сторінка ігор профілю. */
export interface ProfileGamesPageDto {
  items: (GameCardDto | RestrictedGameDto)[];
  more: boolean;
}
