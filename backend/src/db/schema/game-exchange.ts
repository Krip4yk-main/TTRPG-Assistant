import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  date,
  datetime,
  index,
  int,
  mysqlEnum,
  mysqlTable,
  primaryKey,
  smallint,
  uniqueIndex,
  varchar,
} from 'drizzle-orm/mysql-core';
import type { AgeRating, PartnerFeedError } from '@nri/shared';
import { gameSystems } from './catalog.js';
import { partners } from './partners.js';

// drizzle-kit не вміє вантажити ESM-пакет @nri/shared: значення — тут, збіг — через `satisfies`.
const FEED_ERRORS = [
  'invalid_url',
  'blocked_address',
  'dns_failed',
  'connect_failed',
  'timeout',
  'redirect',
  'too_large',
  'http_gone',
  'http_status',
  'bad_content',
  'bad_format',
] as const satisfies PartnerFeedError[];
const AGES = ['none', '16+', '18+', '21+'] as const satisfies AgeRating[];

/**
 * Обмін іграми з партнером (План 93): ключ нашої стрічки для партнера й адреса його стрічки.
 * Діє лише разом із живою співпрацею `game_exchange`.
 */
export const partnerFeeds = mysqlTable(
  'partner_feeds',
  {
    partnerId: bigint('partner_id', { mode: 'number', unsigned: true })
      .primaryKey()
      .references(() => partners.id, { onDelete: 'cascade' }),
    exportKey: varchar('export_key', { length: 32 }),
    exportEnabled: boolean('export_enabled').notNull().default(false),
    importUrl: varchar('import_url', { length: 512 }),
    importEnabled: boolean('import_enabled').notNull().default(false),
    lastPullAt: datetime('last_pull_at', { fsp: 3 }),
    lastError: mysqlEnum('last_error', FEED_ERRORS),
    createdAt: datetime('created_at', { fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`),
    updatedAt: datetime('updated_at', { fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`)
      .$onUpdate(() => new Date()),
  },
  (t) => [uniqueIndex('partner_feeds_export_key_uq').on(t.exportKey)],
);

/** Ігри зі стрічки партнера — копія на момент останнього завантаження. */
export const externalGames = mysqlTable(
  'external_games',
  {
    id: bigint('id', { mode: 'number', unsigned: true }).autoincrement().primaryKey(),
    partnerId: bigint('partner_id', { mode: 'number', unsigned: true })
      .notNull()
      .references(() => partners.id, { onDelete: 'cascade' }),
    extId: varchar('ext_id', { length: 64 }).notNull(),
    url: varchar('url', { length: 512 }).notNull(),
    title: varchar('title', { length: 120 }).notNull(),
    systemName: varchar('system_name', { length: 80 }),
    /** Система з нашого каталогу за назвою — для фільтра систем; `null` — не знайдено. */
    systemId: bigint('system_id', { mode: 'number', unsigned: true }).references(
      () => gameSystems.id,
      { onDelete: 'set null' },
    ),
    format: mysqlEnum('format', ['online', 'offline']).notNull(),
    city: varchar('city', { length: 80 }),
    platform: varchar('platform', { length: 60 }),
    startsAt: datetime('starts_at'),
    seatsFree: smallint('seats_free', { unsigned: true }).notNull(),
    seatsTotal: smallint('seats_total', { unsigned: true }).notNull(),
    language: mysqlEnum('language', ['uk', 'en']).notNull(),
    ageRating: mysqlEnum('age_rating', AGES).notNull(),
    priceUah: int('price_uah', { unsigned: true }),
    gmName: varchar('gm_name', { length: 40 }),
    description: varchar('description', { length: 300 }),
    /** Не пройшла перевірку текстів (`checkPublicText`) — на сайті не показується. */
    textBlocked: boolean('text_blocked').notNull().default(false),
    /** Приховала адміністрація; зберігається між завантаженнями. */
    hidden: boolean('hidden').notNull().default(false),
    fetchedAt: datetime('fetched_at', { fsp: 3 }).notNull(),
  },
  (t) => [
    uniqueIndex('external_games_partner_ext_uq').on(t.partnerId, t.extId),
    index('external_games_starts_idx').on(t.startsAt),
  ],
);

/** Лічильники за день (за Києвом): переходи на сайт партнера й завантаження нашої стрічки. */
export const partnerFeedStats = mysqlTable(
  'partner_feed_stats',
  {
    partnerId: bigint('partner_id', { mode: 'number', unsigned: true })
      .notNull()
      .references(() => partners.id, { onDelete: 'cascade' }),
    day: date('day', { mode: 'string' }).notNull(),
    clicks: int('clicks', { unsigned: true }).notNull().default(0),
    pulls: int('pulls', { unsigned: true }).notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.partnerId, t.day] })],
);
