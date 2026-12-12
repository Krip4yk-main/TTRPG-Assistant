import { z } from 'zod';
import { ACHIEVEMENT_PINS_MAX } from '../achievements/catalog.js';
import { MODERATION_TEXT_MAX } from './moderation.js';

/** Здобута ачівка. Невідомий клієнту ключ (новіший сервер) — пропускається. */
export interface AchievementDto {
  key: string;
  /** ISO UTC; іншим людям — лише день (південь UTC), для років — поля немає. */
  earnedAt?: string;
  /** Частка людей, що мають ачівку, у відсотках (0–100); замало людей — поля немає. */
  rarity?: number;
}

/**
 * Ачівки в публічному профілі (`PublicProfileDto.achievements`). Сховано власником — поля немає
 * (крім нього самого й персоналу: тоді `hidden: true`).
 */
export interface ProfileAchievementsDto {
  /** Вітрина (до `ACHIEVEMENT_PINS_MAX`); не вибрано — останні здобуті. */
  pinned: AchievementDto[];
  /** Скільки здобуто (група років — за одну). */
  total: number;
  /** Рамка аватара — ключ ачівки, що її відкрила. */
  frame?: string;
  hidden?: true;
}

/** `GET /api/users/:publicId/achievements`. */
export interface UserAchievementsDto {
  items: AchievementDto[];
}

/** `GET /api/me/achievements`. */
export interface MyAchievementsDto {
  items: AchievementDto[];
  /**
   * Прогрес ще не здобутих (без прихованих): скільки є з `target`; для обмежених — скільки
   * місць лишилося (усі зайняті — ачівки в прогресі немає).
   */
  progress: { key: string; have: number; left?: number }[];
  /** Вибрана вітрина; порожньо — останні здобуті. */
  pins: string[];
  frame: string | null;
  /** Показувати ачівки іншим. */
  visible: boolean;
}

/** `PUT /api/me/achievements/settings`: лише змінене. */
export const achievementSettingsSchema = z
  .object({
    visible: z.boolean(),
    pins: z
      .array(z.string().max(40))
      .max(ACHIEVEMENT_PINS_MAX)
      .transform((p) => [...new Set(p)]),
    frame: z.string().max(40).nullable(),
  })
  .partial()
  .strict();
export type AchievementSettings = z.output<typeof achievementSettingsSchema>;

/** Ачівки в картці людини для персоналу. */
export interface AdminAchievementDto {
  key: string;
  earnedAt: string;
  /** Відкликано за накрутку (знову не здобудеться); ISO UTC. */
  revokedAt: string | null;
}

/** `POST /api/admin/users/:publicId/achievements/:key/revoke`. */
export const achievementRevokeSchema = z
  .object({ reason: z.string().trim().min(1).max(MODERATION_TEXT_MAX) })
  .strict();
