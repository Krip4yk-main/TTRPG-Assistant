import { sql } from 'drizzle-orm';
import {
  bigint,
  char,
  date,
  datetime,
  index,
  json,
  mysqlTable,
  tinyint,
  uniqueIndex,
  varchar,
} from 'drizzle-orm/mysql-core';

const id = (name: string) => bigint(name, { mode: 'number', unsigned: true });
const createdAt = () =>
  datetime('created_at', { fsp: 3 })
    .notNull()
    .default(sql`CURRENT_TIMESTAMP(3)`);

/**
 * «Спільний час» без реєстрації (План 53). Ключ керування творця — лише хеш. Стирається задачею
 * після `expires_at` (разом із відповідями — CASCADE).
 */
export const timePolls = mysqlTable(
  'time_polls',
  {
    id: id('id').autoincrement().primaryKey(),
    token: char('token', { length: 16 }).notNull(),
    adminHash: char('admin_hash', { length: 64 }).notNull(),
    title: varchar('title', { length: 80 }).notNull(),
    timezone: varchar('timezone', { length: 64 }).notNull(),
    startDate: date('start_date', { mode: 'string' }).notNull(),
    days: tinyint('days', { unsigned: true }).notNull(),
    fromHour: tinyint('from_hour', { unsigned: true }).notNull(),
    toHour: tinyint('to_hour', { unsigned: true }).notNull(),
    expiresAt: datetime('expires_at', { fsp: 3 }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('time_polls_token_uq').on(t.token),
    index('time_polls_expires_idx').on(t.expiresAt),
  ],
);

/** Відповідь: ім'я й клітинки «можу»; ключ правки — лише хеш. */
export const timePollAnswers = mysqlTable(
  'time_poll_answers',
  {
    id: id('id').autoincrement().primaryKey(),
    pollId: id('poll_id')
      .notNull()
      .references(() => timePolls.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 32 }).notNull(),
    editHash: char('edit_hash', { length: 64 }).notNull(),
    cells: json('cells').$type<number[]>().notNull(),
    createdAt: createdAt(),
    updatedAt: datetime('updated_at', { fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`)
      .$onUpdate(() => new Date()),
  },
  (t) => [index('time_poll_answers_poll_idx').on(t.pollId)],
);
