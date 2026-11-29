import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  datetime,
  index,
  json,
  mysqlTable,
  varchar,
} from 'drizzle-orm/mysql-core';
import type { SavedFilters } from '@nri/shared';
import { users } from './users.js';

const id = (name: string) => bigint(name, { mode: 'number', unsigned: true });

/**
 * Збережені фільтри пошуку (План 33), до 5 на людину. `seen_until` — відмітка зведення: ігри,
 * опубліковані не пізніше, вже надіслано (чи вони старіші за ввімкнення); лише зростає, тож жодна
 * гра не повторюється. `digested_at` — останній прогін зведення (один на локальну добу людини).
 */
export const savedSearches = mysqlTable(
  'saved_searches',
  {
    id: id('id').autoincrement().primaryKey(),
    userId: id('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 60 }).notNull(),
    filters: json('filters').$type<SavedFilters>().notNull(),
    notify: boolean('notify').notNull().default(false),
    seenUntil: datetime('seen_until', { fsp: 3 }).notNull(),
    digestedAt: datetime('digested_at', { fsp: 3 }),
    createdAt: datetime('created_at', { fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`),
  },
  (t) => [
    index('saved_searches_user_id_idx').on(t.userId),
    index('saved_searches_notify_user_id_idx').on(t.notify, t.userId),
  ],
);
