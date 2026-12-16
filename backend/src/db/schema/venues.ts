import { sql } from 'drizzle-orm';
import {
  bigint,
  date,
  datetime,
  index,
  int,
  mysqlEnum,
  mysqlTable,
  varchar,
} from 'drizzle-orm/mysql-core';
import type { GameVenueStatus } from '@nri/shared';
import { games } from './games.js';
import { partners } from './partners.js';

// drizzle-kit не вміє вантажити ESM-пакет @nri/shared: значення — тут, збіг — через `satisfies`.
const STATUSES = ['requested', 'confirmed', 'declined'] as const satisfies GameVenueStatus[];

/** Дані закладу (План 86): веде власник закладу; `dataUpdatedAt` — коли востаннє перевіряли. */
export const venues = mysqlTable('venues', {
  partnerId: bigint('partner_id', { mode: 'number', unsigned: true })
    .primaryKey()
    .references(() => partners.id, { onDelete: 'cascade' }),
  address: varchar('address', { length: 200 }).notNull(),
  hours: varchar('hours', { length: 300 }).notNull().default(''),
  conditions: varchar('conditions', { length: 1000 }).notNull().default(''),
  tablesCount: int('tables_count', { unsigned: true }).notNull().default(0),
  dataUpdatedAt: datetime('data_updated_at', { fsp: 3 })
    .notNull()
    .default(sql`CURRENT_TIMESTAMP(3)`),
});

/** Заклад гри: запит столу, який заклад підтверджує чи відхиляє. Одна гра — один заклад. */
export const gameVenues = mysqlTable(
  'game_venues',
  {
    gameId: bigint('game_id', { mode: 'number', unsigned: true })
      .primaryKey()
      .references(() => games.id, { onDelete: 'cascade' }),
    partnerId: bigint('partner_id', { mode: 'number', unsigned: true })
      .notNull()
      .references(() => partners.id, { onDelete: 'cascade' }),
    status: mysqlEnum('status', STATUSES).notNull(),
    note: varchar('note', { length: 300 }).notNull().default(''),
    answer: varchar('answer', { length: 300 }).notNull().default(''),
    requestedAt: datetime('requested_at', { fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`),
    answeredAt: datetime('answered_at', { fsp: 3 }),
    /** Телефон майстра для закладу; видаляється разом із запитом. */
    phone: varchar('phone', { length: 32 }),
  },
  (t) => [index('game_venues_partner_idx').on(t.partnerId)],
);

/** Тихі години закладу (План 87): день тижня (0 = пн), хвилини від півночі за Києвом. */
export const venueQuietWindows = mysqlTable(
  'venue_quiet_windows',
  {
    id: bigint('id', { mode: 'number', unsigned: true }).autoincrement().primaryKey(),
    partnerId: bigint('partner_id', { mode: 'number', unsigned: true })
      .notNull()
      .references(() => partners.id, { onDelete: 'cascade' }),
    weekday: int('weekday', { unsigned: true }).notNull(),
    startMin: int('start_min', { unsigned: true }).notNull(),
    endMin: int('end_min', { unsigned: true }).notNull(),
    offer: varchar('offer', { length: 200 }).notNull(),
    until: date('until', { mode: 'string' }),
  },
  (t) => [index('venue_quiet_windows_partner_idx').on(t.partnerId)],
);
