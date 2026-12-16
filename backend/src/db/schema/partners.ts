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
  varchar,
} from 'drizzle-orm/mysql-core';
import type { ClubGmStatus, PartnerItemKind, PartnerKind, PartnershipStatus } from '@nri/shared';
import { gameSystems } from './catalog.js';
import { games } from './games.js';
import { users } from './users.js';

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
const CLUB_GM_STATUSES = [
  'invited',
  'requested',
  'accepted',
  'declined',
] as const satisfies ClubGmStatus[];
const ITEM_KINDS = ['rulebook', 'dice', 'set', 'other'] as const satisfies PartnerItemKind[];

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
  /** Власник клубу на сайті (План 84): запрошує майстрів. Призначає адміністрація. */
  ownerUserId: bigint('owner_user_id', { mode: 'number', unsigned: true }).references(
    () => users.id,
    { onDelete: 'set null' },
  ),
  /** Публічні контакти (телефон, месенджер) — партнер веде сам у кабінеті. */
  contacts: varchar('contacts', { length: 300 }).notNull().default(''),
  /** «Перевірений партнер» (План 92): коли адміністрація перевірила організацію. */
  verifiedAt: datetime('verified_at', { fsp: 3 }),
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

/**
 * Товари крамниці (План 83): що потрібно для гри. Лише посилання на сайт крамниці, без цін;
 * `inStock = false` — товар не показується.
 */
export const partnerItems = mysqlTable(
  'partner_items',
  {
    id: bigint('id', { mode: 'number', unsigned: true }).autoincrement().primaryKey(),
    partnerId: bigint('partner_id', { mode: 'number', unsigned: true })
      .notNull()
      .references(() => partners.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 120 }).notNull(),
    kind: mysqlEnum('kind', ITEM_KINDS).notNull(),
    url: varchar('url', { length: 512 }).notNull(),
    inStock: boolean('in_stock').notNull().default(true),
    createdAt: datetime('created_at', { fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`),
    updatedAt: datetime('updated_at', { fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`)
      .$onUpdate(() => new Date()),
  },
  (t) => [index('partner_items_partner_idx').on(t.partnerId)],
);

/** Для яких систем каталогу товар. */
export const partnerItemSystems = mysqlTable(
  'partner_item_systems',
  {
    itemId: bigint('item_id', { mode: 'number', unsigned: true })
      .notNull()
      .references(() => partnerItems.id, { onDelete: 'cascade' }),
    systemId: bigint('system_id', { mode: 'number', unsigned: true })
      .notNull()
      .references(() => gameSystems.id, { onDelete: 'cascade' }),
  },
  (t) => [
    primaryKey({ columns: [t.itemId, t.systemId] }),
    index('partner_item_systems_system_idx').on(t.systemId),
  ],
);

/** Переходи на товар за день (за Києвом): лише число, без людей і адрес. */
export const partnerItemClicks = mysqlTable(
  'partner_item_clicks',
  {
    itemId: bigint('item_id', { mode: 'number', unsigned: true })
      .notNull()
      .references(() => partnerItems.id, { onDelete: 'cascade' }),
    day: date('day', { mode: 'string' }).notNull(),
    clicks: int('clicks', { unsigned: true }).notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.itemId, t.day] })],
);

/** Майстри клубу (План 84): власник запрошує, майстер підтверджує або відхиляє. */
export const clubGms = mysqlTable(
  'club_gms',
  {
    partnerId: bigint('partner_id', { mode: 'number', unsigned: true })
      .notNull()
      .references(() => partners.id, { onDelete: 'cascade' }),
    userId: bigint('user_id', { mode: 'number', unsigned: true })
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    status: mysqlEnum('status', CLUB_GM_STATUSES).notNull(),
    invitedAt: datetime('invited_at', { fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`),
    respondedAt: datetime('responded_at', { fsp: 3 }),
  },
  (t) => [
    primaryKey({ columns: [t.partnerId, t.userId] }),
    index('club_gms_user_idx').on(t.userId),
  ],
);

/** Клуби гри (План 84): один основний (`main`) і кілька партнерських. */
export const gameClubs = mysqlTable(
  'game_clubs',
  {
    gameId: bigint('game_id', { mode: 'number', unsigned: true })
      .notNull()
      .references(() => games.id, { onDelete: 'cascade' }),
    partnerId: bigint('partner_id', { mode: 'number', unsigned: true })
      .notNull()
      .references(() => partners.id, { onDelete: 'cascade' }),
    main: boolean('main').notNull().default(false),
  },
  (t) => [
    primaryKey({ columns: [t.gameId, t.partnerId] }),
    index('game_clubs_partner_idx').on(t.partnerId),
  ],
);

/**
 * Команда партнера (План 92): координатори, яких додав власник. Мають ті самі розділи, що й
 * власник, крім керування командою; профіль і товари — лише з `can_edit_profile`.
 */
export const partnerMembers = mysqlTable(
  'partner_members',
  {
    partnerId: bigint('partner_id', { mode: 'number', unsigned: true })
      .notNull()
      .references(() => partners.id, { onDelete: 'cascade' }),
    userId: bigint('user_id', { mode: 'number', unsigned: true })
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    canEditProfile: boolean('can_edit_profile').notNull().default(false),
    createdAt: datetime('created_at', { fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`),
  },
  (t) => [
    primaryKey({ columns: [t.partnerId, t.userId] }),
    index('partner_members_user_idx').on(t.userId),
  ],
);
