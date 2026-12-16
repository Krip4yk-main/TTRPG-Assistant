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
import type { PosterPostState } from '@nri/shared';
import { partners } from './partners.js';

// drizzle-kit не вміє вантажити ESM-пакет @nri/shared: значення — тут, збіг — через `satisfies`.
const POST_STATES = ['pending', 'posted', 'failed'] as const satisfies PosterPostState[];

/** Окремі події партнера для «Афіші» (План 88): дата й час — за Києвом. */
export const partnerEvents = mysqlTable(
  'partner_events',
  {
    id: bigint('id', { mode: 'number', unsigned: true }).autoincrement().primaryKey(),
    partnerId: bigint('partner_id', { mode: 'number', unsigned: true })
      .notNull()
      .references(() => partners.id, { onDelete: 'cascade' }),
    title: varchar('title', { length: 120 }).notNull(),
    description: varchar('description', { length: 1000 }).notNull().default(''),
    date: date('date', { mode: 'string' }).notNull(),
    startTime: varchar('start_time', { length: 5 }).notNull(),
    place: varchar('place', { length: 200 }).notNull().default(''),
    url: varchar('url', { length: 500 }),
    createdAt: datetime('created_at', { fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`),
  },
  (t) => [
    index('partner_events_partner_date_idx').on(t.partnerId, t.date),
    index('partner_events_date_idx').on(t.date),
  ],
);

/**
 * Допис афіші в Telegram-каналі: рядок на тиждень (`week` — понеділок за Києвом), з'являється,
 * коли адміністрація натискає «Опублікувати». `pending` — чекає бота, `posted` — у каналі,
 * `failed` — спроби вичерпано чи відповідь Telegram неясна (можна натиснути знову).
 */
export const posterPosts = mysqlTable('poster_posts', {
  week: date('week', { mode: 'string' }).primaryKey(),
  state: mysqlEnum('state', POST_STATES).notNull().default('pending'),
  chatId: varchar('chat_id', { length: 64 }),
  messageId: bigint('message_id', { mode: 'number' }),
  attempts: int('attempts').notNull().default(0),
  nextTryAt: datetime('next_try_at', { fsp: 3 })
    .notNull()
    .default(sql`CURRENT_TIMESTAMP(3)`),
  lockedUntil: datetime('locked_until', { fsp: 3 }),
  lastError: varchar('last_error', { length: 255 }),
  approvedBy: bigint('approved_by', { mode: 'number', unsigned: true }),
  postedAt: datetime('posted_at', { fsp: 3 }),
  createdAt: datetime('created_at', { fsp: 3 })
    .notNull()
    .default(sql`CURRENT_TIMESTAMP(3)`),
});
