import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  datetime,
  json,
  mysqlEnum,
  mysqlTable,
  primaryKey,
  text,
  varchar,
} from 'drizzle-orm/mysql-core';
import type { ExperienceLevel, PreferredFormat, ProfilePrivacyKey } from '@nri/shared';
import { games } from './games.js';
import { users } from './users.js';

export const userProfiles = mysqlTable('user_profiles', {
  userId: bigint('user_id', { mode: 'number', unsigned: true })
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  bio: text('bio'),
  city: varchar('city', { length: 80 }),
  favoriteSystemIds: json('favorite_system_ids')
    .$type<number[]>()
    .notNull()
    .default(sql`(json_array())`),
  preferredFormats: json('preferred_formats')
    .$type<PreferredFormat[]>()
    .notNull()
    .default(sql`(json_array())`),
  experience: mysqlEnum('experience', [
    'none',
    'beginner',
    'intermediate',
    'veteran',
  ]).$type<ExperienceLevel>(),
  /** «Радий новачкам» (План 69). */
  welcomesNewcomers: boolean('welcomes_newcomers').notNull().default(false),
  privacy: json('privacy')
    .$type<Partial<Record<ProfilePrivacyKey, boolean>>>()
    .notNull()
    .default(sql`(json_object())`),
});

/**
 * Ігри, які користувач прибрав зі свого публічного профілю (історія як майстра чи гравця).
 * Чужим глядачам і гостям гра не показується; сам користувач і персонал бачать її з позначкою.
 * Сторінки самих ігор, лічильники й рейтинги це не змінює. Прихована гра — на рівні користувача:
 * вона лишається видимою в профілях інших учасників.
 */
export const hiddenProfileGames = mysqlTable(
  'hidden_profile_games',
  {
    userId: bigint('user_id', { mode: 'number', unsigned: true })
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    gameId: bigint('game_id', { mode: 'number', unsigned: true })
      .notNull()
      .references(() => games.id, { onDelete: 'cascade' }),
    createdAt: datetime('created_at', { fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`),
  },
  (t) => [primaryKey({ columns: [t.userId, t.gameId] })],
);
