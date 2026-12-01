import { sql } from 'drizzle-orm';
import {
  bigint,
  datetime,
  mysqlEnum,
  mysqlTable,
  primaryKey,
  varchar,
} from 'drizzle-orm/mysql-core';
import type { LegalDoc } from '@nri/shared';
import { users } from './users.js';

// drizzle-kit не вміє вантажити ESM-пакет @nri/shared: значення — тут, збіг — через `satisfies`.
const LEGAL_DOC_KEYS = ['terms', 'privacy', 'limits', 'staff'] as const satisfies LegalDoc[];

/**
 * Хто яку редакцію правового тексту прийняв (План 38); `limits` — згода на «Мої межі», її
 * відкликання видаляє рядок.
 */
export const legalAcceptances = mysqlTable(
  'legal_acceptances',
  {
    userId: bigint('user_id', { mode: 'number', unsigned: true })
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    doc: mysqlEnum('doc', LEGAL_DOC_KEYS).notNull(),
    version: varchar('version', { length: 16 }).notNull(),
    acceptedAt: datetime('accepted_at', { fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`),
  },
  (t) => [primaryKey({ columns: [t.userId, t.doc, t.version] })],
);
