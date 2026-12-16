import { sql } from 'drizzle-orm';
import {
  bigint,
  date,
  datetime,
  index,
  mysqlEnum,
  mysqlTable,
  varchar,
} from 'drizzle-orm/mysql-core';
import type { PartnerKind, PartnershipStatus } from '@nri/shared';

// drizzle-kit не вміє вантажити ESM-пакет @nri/shared: значення — тут, збіг — через `satisfies`.
const KINDS = [
  'club',
  'venue',
  'shop',
  'publisher',
  'event',
  'other',
] as const satisfies PartnerKind[];
const STATUSES = ['draft', 'active', 'paused', 'ended'] as const satisfies PartnershipStatus[];

/**
 * Партнери (План 82): бізнес, з яким є домовленість. Публічні поля — назва, вид, місто, опис,
 * логотип, сайт; `contact` і `note` — лише для адмінки.
 */
export const partners = mysqlTable('partners', {
  id: bigint('id', { mode: 'number', unsigned: true }).autoincrement().primaryKey(),
  name: varchar('name', { length: 80 }).notNull(),
  kind: mysqlEnum('kind', KINDS).notNull(),
  city: varchar('city', { length: 80 }),
  description: varchar('description', { length: 300 }).notNull().default(''),
  logoUrl: varchar('logo_url', { length: 512 }),
  websiteUrl: varchar('website_url', { length: 512 }),
  contact: varchar('contact', { length: 300 }).notNull().default(''),
  note: varchar('note', { length: 2000 }).notNull().default(''),
  createdAt: datetime('created_at', { fsp: 3 })
    .notNull()
    .default(sql`CURRENT_TIMESTAMP(3)`),
  updatedAt: datetime('updated_at', { fsp: 3 })
    .notNull()
    .default(sql`CURRENT_TIMESTAMP(3)`)
    .$onUpdate(() => new Date()),
});

/**
 * Співпраця з партнером: тип (`PARTNERSHIP_TYPES`; рядок, бо кожен B2B-план додає свій), стан і
 * строк. На сайті — лише «жива» (`isPartnershipLive`). `endingNotifiedAt` — персонал уже отримав
 * «закінчується за 7 днів»; зміна `endsOn` її скидає.
 */
export const partnerships = mysqlTable(
  'partnerships',
  {
    id: bigint('id', { mode: 'number', unsigned: true }).autoincrement().primaryKey(),
    partnerId: bigint('partner_id', { mode: 'number', unsigned: true })
      .notNull()
      .references(() => partners.id, { onDelete: 'cascade' }),
    type: varchar('type', { length: 32 }).notNull(),
    status: mysqlEnum('status', STATUSES).notNull().default('draft'),
    startsOn: date('starts_on', { mode: 'string' }).notNull(),
    endsOn: date('ends_on', { mode: 'string' }),
    terms: varchar('terms', { length: 2000 }).notNull().default(''),
    endingNotifiedAt: datetime('ending_notified_at', { fsp: 3 }),
    createdAt: datetime('created_at', { fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`),
    updatedAt: datetime('updated_at', { fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`)
      .$onUpdate(() => new Date()),
  },
  (t) => [
    index('partnerships_partner_idx').on(t.partnerId),
    index('partnerships_status_type_idx').on(t.status, t.type),
  ],
);
