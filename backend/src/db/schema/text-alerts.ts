import { sql } from 'drizzle-orm';
import {
  bigint,
  char,
  datetime,
  index,
  json,
  mysqlEnum,
  mysqlTable,
  text,
  uniqueIndex,
  varchar,
} from 'drizzle-orm/mysql-core';
import type { TextAlertField, TextAlertReason, TextAlertSource, TextAlertState } from '@nri/shared';
import { users } from './users.js';

// drizzle-kit не вміє вантажити ESM-пакет @nri/shared: значення — тут, збіг — через `satisfies`.
const SOURCES = ['nickname', 'profile', 'game', 'rating'] as const satisfies TextAlertSource[];
const STATES = ['open', 'false_alarm', 'handled'] as const satisfies TextAlertState[];

const id = (name: string) => bigint(name, { mode: 'number', unsigned: true });

/**
 * Підозрілі публічні тексти й ніки (План 37). Рядки не видаляються; той самий текст того самого
 * поля — один рядок (UNIQUE за хешем). «Стерти назавжди» знеособлює: без автора, тексту, причин і
 * з `entity_id` = 0 (ознака стертого). Позначки користувача й адміністрації — незалежні.
 */
export const textAlerts = mysqlTable(
  'text_alerts',
  {
    id: id('id').autoincrement().primaryKey(),
    userId: id('user_id').references(() => users.id, { onDelete: 'set null' }),
    source: mysqlEnum('source', SOURCES).notNull(),
    /** id користувача (нік, профіль), гри чи оцінки; 0 — знеособлено. */
    entityId: id('entity_id').notNull(),
    field: varchar('field', { length: 32 }).$type<TextAlertField>().notNull(),
    /** Знімок тексту (перші `TEXT_ALERT_TEXT_MAX` символів). */
    text: text('text').notNull(),
    /** SHA-256 повного тексту. */
    textHash: char('text_hash', { length: 64 }).notNull(),
    reasons: json('reasons').$type<TextAlertReason[]>().notNull(),
    userFalseAt: datetime('user_false_at', { fsp: 3 }),
    adminState: mysqlEnum('admin_state', STATES).notNull().default('open'),
    adminBy: id('admin_by').references(() => users.id, { onDelete: 'set null' }),
    adminAt: datetime('admin_at', { fsp: 3 }),
    /** Текст змінено чи прибрано з публічного; повернення того самого тексту знімає позначку. */
    supersededAt: datetime('superseded_at', { fsp: 3 }),
    createdAt: datetime('created_at', { fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`),
  },
  (t) => [
    uniqueIndex('text_alerts_text_uq').on(t.source, t.entityId, t.field, t.textHash),
    index('text_alerts_state_id_idx').on(t.adminState, t.id),
    index('text_alerts_user_id_idx').on(t.userId),
  ],
);
