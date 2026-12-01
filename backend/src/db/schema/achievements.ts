import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  datetime,
  index,
  json,
  mysqlTable,
  primaryKey,
  varchar,
} from 'drizzle-orm/mysql-core';
import { users } from './users.js';

const userRef = () =>
  bigint('user_id', { mode: 'number', unsigned: true })
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' });

/**
 * Здобуті ачівки (`ACHIEVEMENTS` у `@nri/shared`). Відкликана (накрутка) лишається рядком із
 * `revoked_at`, тож знову не здобувається.
 */
export const userAchievements = mysqlTable(
  'user_achievements',
  {
    userId: userRef(),
    key: varchar('achievement_key', { length: 40 }).notNull(),
    /** Мить події, що її здобула (може бути задовго до запису — підрахунок заднім числом). */
    earnedAt: datetime('earned_at').notNull(),
    createdAt: datetime('created_at')
      .notNull()
      .default(sql`CURRENT_TIMESTAMP`),
    revokedAt: datetime('revoked_at'),
  },
  (t) => [primaryKey({ columns: [t.userId, t.key] }), index('user_achievements_key_idx').on(t.key)],
);

/** Показ ачівок; рядка немає — видно всім, вітрина з останніх здобутих, без рамки. */
export const achievementSettings = mysqlTable('achievement_settings', {
  userId: userRef().primaryKey(),
  visible: boolean('visible').notNull().default(true),
  pins: json('pins')
    .$type<string[]>()
    .notNull()
    .default(sql`(json_array())`),
  frame: varchar('frame', { length: 40 }),
});
