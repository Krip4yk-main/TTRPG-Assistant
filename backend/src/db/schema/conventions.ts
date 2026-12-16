import { sql } from 'drizzle-orm';
import {
  bigint,
  date,
  datetime,
  index,
  int,
  mysqlEnum,
  mysqlTable,
  uniqueIndex,
  varchar,
} from 'drizzle-orm/mysql-core';
import { partners } from './partners.js';
import { users } from './users.js';

const SIGNUP_STATUSES = ['signed', 'queued'] as const;

/** Конвент (План 91): захід партнера на 1–7 днів; дати й час слотів — за Києвом. */
export const conventions = mysqlTable(
  'conventions',
  {
    id: bigint('id', { mode: 'number', unsigned: true }).autoincrement().primaryKey(),
    partnerId: bigint('partner_id', { mode: 'number', unsigned: true })
      .notNull()
      .references(() => partners.id, { onDelete: 'cascade' }),
    title: varchar('title', { length: 120 }).notNull(),
    description: varchar('description', { length: 2000 }).notNull().default(''),
    city: varchar('city', { length: 80 }).notNull().default(''),
    address: varchar('address', { length: 200 }).notNull().default(''),
    startsOn: date('starts_on', { mode: 'string' }).notNull(),
    endsOn: date('ends_on', { mode: 'string' }).notNull(),
    signupUntil: datetime('signup_until', { fsp: 3 }),
    maxSignups: int('max_signups', { unsigned: true }),
    createdAt: datetime('created_at', { fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`),
    updatedAt: datetime('updated_at', { fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`)
      .$onUpdate(() => new Date()),
  },
  (t) => [
    index('conventions_partner_idx').on(t.partnerId),
    index('conventions_ends_idx').on(t.endsOn),
  ],
);

export const conventionRooms = mysqlTable(
  'convention_rooms',
  {
    id: bigint('id', { mode: 'number', unsigned: true }).autoincrement().primaryKey(),
    conventionId: bigint('convention_id', { mode: 'number', unsigned: true })
      .notNull()
      .references(() => conventions.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 80 }).notNull(),
  },
  (t) => [index('convention_rooms_conv_idx').on(t.conventionId)],
);

export const conventionSlots = mysqlTable(
  'convention_slots',
  {
    id: bigint('id', { mode: 'number', unsigned: true }).autoincrement().primaryKey(),
    conventionId: bigint('convention_id', { mode: 'number', unsigned: true })
      .notNull()
      .references(() => conventions.id, { onDelete: 'cascade' }),
    roomId: bigint('room_id', { mode: 'number', unsigned: true })
      .notNull()
      .references(() => conventionRooms.id, { onDelete: 'cascade' }),
    day: date('day', { mode: 'string' }).notNull(),
    startTime: varchar('start_time', { length: 5 }).notNull(),
    endTime: varchar('end_time', { length: 5 }).notNull(),
    title: varchar('title', { length: 120 }).notNull(),
    gmUserId: bigint('gm_user_id', { mode: 'number', unsigned: true }).references(() => users.id, {
      onDelete: 'set null',
    }),
    seats: int('seats', { unsigned: true }).notNull(),
    note: varchar('note', { length: 300 }).notNull().default(''),
  },
  (t) => [index('convention_slots_conv_day_idx').on(t.conventionId, t.day)],
);

export const conventionSignups = mysqlTable(
  'convention_signups',
  {
    id: bigint('id', { mode: 'number', unsigned: true }).autoincrement().primaryKey(),
    slotId: bigint('slot_id', { mode: 'number', unsigned: true })
      .notNull()
      .references(() => conventionSlots.id, { onDelete: 'cascade' }),
    conventionId: bigint('convention_id', { mode: 'number', unsigned: true })
      .notNull()
      .references(() => conventions.id, { onDelete: 'cascade' }),
    userId: bigint('user_id', { mode: 'number', unsigned: true })
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    status: mysqlEnum('status', SIGNUP_STATUSES).notNull(),
    createdAt: datetime('created_at', { fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`),
  },
  (t) => [
    uniqueIndex('convention_signups_slot_user_uq').on(t.slotId, t.userId),
    index('convention_signups_conv_user_idx').on(t.conventionId, t.userId),
  ],
);
