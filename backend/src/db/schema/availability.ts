import {
  bigint,
  char,
  json,
  mysqlTable,
  primaryKey,
  smallint,
  tinyint,
} from 'drizzle-orm/mysql-core';
import type { DayRange } from '@nri/shared';
import { users } from './users.js';

const userRef = () =>
  bigint('user_id', { mode: 'number', unsigned: true })
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' });

export const availabilitySlots = mysqlTable(
  'availability_slots',
  {
    userId: userRef(),
    weekday: tinyint('weekday').notNull(),
    startMin: smallint('start_min').notNull(),
    endMin: smallint('end_min').notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.weekday, t.startMin] })],
);

/** Зайняті інтервали тижня: не перетинаються з вільними (`availability_slots`). */
export const availabilityBusySlots = mysqlTable(
  'availability_busy_slots',
  {
    userId: userRef(),
    weekday: tinyint('weekday').notNull(),
    startMin: smallint('start_min').notNull(),
    endMin: smallint('end_min').notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.weekday, t.startMin] })],
);

export const availabilityBusyDates = mysqlTable(
  'availability_busy_dates',
  {
    userId: userRef(),
    date: char('date', { length: 10 }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.date] })],
);

/**
 * Особливі дні (План 54): на свою дату замінюють типовий тиждень — і вільне, і зайняте.
 * Минулі стирає щоденна задача.
 */
export const availabilityDays = mysqlTable(
  'availability_days',
  {
    userId: userRef(),
    date: char('date', { length: 10 }).notNull(),
    slots: json('slots').$type<DayRange[]>().notNull(),
    busySlots: json('busy_slots').$type<DayRange[]>().notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.date] })],
);
