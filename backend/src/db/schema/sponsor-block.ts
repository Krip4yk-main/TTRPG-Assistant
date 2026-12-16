import { bigint, date, int, mysqlTable, primaryKey } from 'drizzle-orm/mysql-core';
import { partners } from './partners.js';

/** Покази й переходи блоку «Спонсор сайту» за днями (за Києвом), План 90: лише числа. */
export const partnerSponsorStats = mysqlTable(
  'partner_sponsor_stats',
  {
    partnerId: bigint('partner_id', { mode: 'number', unsigned: true })
      .notNull()
      .references(() => partners.id, { onDelete: 'cascade' }),
    day: date('day', { mode: 'string' }).notNull(),
    views: int('views', { unsigned: true }).notNull().default(0),
    clicks: int('clicks', { unsigned: true }).notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.partnerId, t.day] })],
);
