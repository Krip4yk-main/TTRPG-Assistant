import { sql } from 'drizzle-orm';
import {
  bigint,
  datetime,
  index,
  int,
  mysqlEnum,
  mysqlTable,
  varchar,
} from 'drizzle-orm/mysql-core';
import type { SponsorStatus } from '@nri/shared';

const STATUSES = ['draft', 'published'] as const satisfies SponsorStatus[];

/**
 * Спонсори (План 24): публічний список — лише `published`, за `sort`, потім `id`. Логотип і
 * сайт — зовнішні https-посилання (у себе не зберігаємо, як аватари й обкладинки).
 */
export const sponsors = mysqlTable(
  'sponsors',
  {
    id: bigint('id', { mode: 'number', unsigned: true }).autoincrement().primaryKey(),
    name: varchar('name', { length: 80 }).notNull(),
    description: varchar('description', { length: 300 }).notNull(),
    logoUrl: varchar('logo_url', { length: 512 }).notNull(),
    websiteUrl: varchar('website_url', { length: 512 }),
    sort: int('sort', { unsigned: true }).notNull().default(0),
    status: mysqlEnum('status', STATUSES).notNull().default('draft'),
    createdAt: datetime('created_at', { fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`),
    updatedAt: datetime('updated_at', { fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`)
      .$onUpdate(() => new Date()),
  },
  (t) => [index('sponsors_status_sort_idx').on(t.status, t.sort, t.id)],
);
