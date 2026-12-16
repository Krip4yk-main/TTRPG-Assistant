import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  date,
  datetime,
  index,
  int,
  json,
  mysqlEnum,
  mysqlTable,
  primaryKey,
  varchar,
} from 'drizzle-orm/mysql-core';
import type { ClubEventRepeat, ClubEventSignupStatus } from '@nri/shared';
import { gameSystems } from './catalog.js';
import { partners } from './partners.js';
import { users } from './users.js';

// drizzle-kit не вміє вантажити ESM-пакет @nri/shared: значення — тут, збіг — через `satisfies`.
const REPEATS = ['once', 'weekly'] as const satisfies ClubEventRepeat[];
const SIGNUP_STATUSES = ['signed', 'queued'] as const satisfies ClubEventSignupStatus[];

/** Відкриті ігротеки клубу (План 85): правило дат — за Києвом, без збереження окремих дат. */
export const clubEvents = mysqlTable(
  'club_events',
  {
    id: bigint('id', { mode: 'number', unsigned: true }).autoincrement().primaryKey(),
    partnerId: bigint('partner_id', { mode: 'number', unsigned: true })
      .notNull()
      .references(() => partners.id, { onDelete: 'cascade' }),
    title: varchar('title', { length: 120 }).notNull(),
    description: varchar('description', { length: 1000 }).notNull().default(''),
    place: varchar('place', { length: 200 }).notNull().default(''),
    startTime: varchar('start_time', { length: 5 }).notNull(),
    durationMinutes: int('duration_minutes', { unsigned: true }).notNull(),
    repeat: mysqlEnum('repeat', REPEATS).notNull(),
    weekdays: json('weekdays').$type<number[]>().notNull(),
    intervalWeeks: int('interval_weeks', { unsigned: true }).notNull().default(1),
    startsOn: date('starts_on', { mode: 'string' }).notNull(),
    endsOn: date('ends_on', { mode: 'string' }),
    skips: json('skips').$type<string[]>().notNull(),
    createdAt: datetime('created_at', { fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`),
    updatedAt: datetime('updated_at', { fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`)
      .$onUpdate(() => new Date()),
  },
  (t) => [index('club_events_partner_idx').on(t.partnerId)],
);

/** Стіл ігротеки: діє на кожну дату. */
export const clubEventTables = mysqlTable(
  'club_event_tables',
  {
    id: bigint('id', { mode: 'number', unsigned: true }).autoincrement().primaryKey(),
    eventId: bigint('event_id', { mode: 'number', unsigned: true })
      .notNull()
      .references(() => clubEvents.id, { onDelete: 'cascade' }),
    gmUserId: bigint('gm_user_id', { mode: 'number', unsigned: true })
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    title: varchar('title', { length: 120 }).notNull(),
    systemId: bigint('system_id', { mode: 'number', unsigned: true }).references(
      () => gameSystems.id,
      { onDelete: 'set null' },
    ),
    seats: int('seats', { unsigned: true }).notNull(),
    note: varchar('note', { length: 300 }).notNull().default(''),
  },
  (t) => [index('club_event_tables_event_idx').on(t.eventId)],
);

/** Запис гравця на стіл на дату: місце або черга; `came` позначає лише власник клубу. */
export const clubEventSignups = mysqlTable(
  'club_event_signups',
  {
    tableId: bigint('table_id', { mode: 'number', unsigned: true })
      .notNull()
      .references(() => clubEventTables.id, { onDelete: 'cascade' }),
    date: date('date', { mode: 'string' }).notNull(),
    userId: bigint('user_id', { mode: 'number', unsigned: true })
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    status: mysqlEnum('status', SIGNUP_STATUSES).notNull(),
    came: boolean('came'),
    /** Телефон гравця для клубу; видаляється разом із записом. */
    phone: varchar('phone', { length: 32 }),
    createdAt: datetime('created_at', { fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`),
  },
  (t) => [
    primaryKey({ columns: [t.tableId, t.date, t.userId] }),
    index('club_event_signups_user_idx').on(t.userId),
  ],
);
