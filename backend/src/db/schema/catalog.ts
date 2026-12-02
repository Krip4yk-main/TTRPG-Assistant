import { bigint, boolean, int, json, mysqlTable, varchar } from 'drizzle-orm/mysql-core';
import type { SystemDiceRules } from '@nri/shared';

export const genres = mysqlTable('genres', {
  id: bigint('id', { mode: 'number', unsigned: true }).autoincrement().primaryKey(),
  slug: varchar('slug', { length: 40 }).notNull().unique(),
  sort: int('sort').notNull().default(0),
});

export const gameSystems = mysqlTable('game_systems', {
  id: bigint('id', { mode: 'number', unsigned: true }).autoincrement().primaryKey(),
  slug: varchar('slug', { length: 40 }).notNull().unique(),
  name: varchar('name', { length: 80 }).notNull(),
  defaultGenreId: bigint('default_genre_id', { mode: 'number', unsigned: true })
    .notNull()
    .references(() => genres.id),
  sort: int('sort').notNull().default(0),
  isActive: boolean('is_active').notNull().default(true),
  /** Крити й провали (План 55); NULL — невідомо, діють типові 20 / 1 на d20. */
  diceRules: json('dice_rules').$type<SystemDiceRules>(),
  /** Правовласник і його сайт (сторінка «Системи»). */
  publisher: varchar('publisher', { length: 120 }),
  publisherUrl: varchar('publisher_url', { length: 255 }),
});

export const contentWarnings = mysqlTable('content_warnings', {
  id: bigint('id', { mode: 'number', unsigned: true }).autoincrement().primaryKey(),
  slug: varchar('slug', { length: 40 }).notNull().unique(),
  sort: int('sort').notNull().default(0),
});
