import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  datetime,
  index,
  json,
  mysqlEnum,
  mysqlTable,
  primaryKey,
  varchar,
} from 'drizzle-orm/mysql-core';
import { games } from './games.js';
import { users } from './users.js';

const id = (name: string) => bigint(name, { mode: 'number', unsigned: true });
const createdAt = () =>
  datetime('created_at')
    .notNull()
    .default(sql`CURRENT_TIMESTAMP`);

/** «Шукаю гру» — один запит на людину; видно майстрам із відкритим набором до `expires_at`. */
export const playerRequests = mysqlTable(
  'player_requests',
  {
    userId: id('user_id')
      .primaryKey()
      .references(() => users.id, { onDelete: 'cascade' }),
    systemIds: json('system_ids').$type<number[]>().notNull(),
    genreIds: json('genre_ids').$type<number[]>().notNull(),
    /** «Не хочу грати в…» (План 59). */
    excludeSystemIds: json('exclude_system_ids')
      .$type<number[]>()
      .notNull()
      .default(sql`(json_array())`),
    excludeGenreIds: json('exclude_genre_ids')
      .$type<number[]>()
      .notNull()
      .default(sql`(json_array())`),
    /** NULL — будь-який. */
    format: mysqlEnum('format', ['online', 'offline']),
    city: varchar('city', { length: 80 }),
    kind: mysqlEnum('kind', ['oneshot', 'campaign', 'module']),
    language: mysqlEnum('language', ['uk', 'en']),
    freeOnly: boolean('free_only').notNull().default(false),
    about: varchar('about', { length: 500 }).notNull().default(''),
    paused: boolean('paused').notNull().default(false),
    expiresAt: datetime('expires_at').notNull(),
    createdAt: createdAt(),
    updatedAt: datetime('updated_at')
      .notNull()
      .default(sql`CURRENT_TIMESTAMP`),
  },
  (t) => [index('player_requests_expires_at_idx').on(t.expiresAt)],
);

/** Запрошення гравця на гру: одне на пару, без вільного тексту. */
export const gameInvites = mysqlTable(
  'game_invites',
  {
    gameId: id('game_id')
      .notNull()
      .references(() => games.id, { onDelete: 'cascade' }),
    userId: id('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    status: mysqlEnum('status', ['pending', 'accepted', 'declined']).notNull().default('pending'),
    createdAt: createdAt(),
    decidedAt: datetime('decided_at'),
  },
  (t) => [
    primaryKey({ columns: [t.gameId, t.userId] }),
    index('game_invites_user_id_idx').on(t.userId),
  ],
);
