import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  datetime,
  index,
  int,
  json,
  mysqlEnum,
  mysqlTable,
  varchar,
} from 'drizzle-orm/mysql-core';
import type { DiceRollPart } from '@nri/shared';
import { games } from './games.js';
import { users } from './users.js';

const id = (name: string) => bigint(name, { mode: 'number', unsigned: true });

/**
 * Кидки кубиків у грі (План 54): кидає сервер, бачать майстер і учасники. Стираються
 * щоденною задачею через `GAME_ROLL_KEEP_DAYS`.
 */
export const gameRolls = mysqlTable(
  'game_rolls',
  {
    id: id('id').autoincrement().primaryKey(),
    gameId: id('game_id')
      .notNull()
      .references(() => games.id, { onDelete: 'cascade' }),
    userId: id('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    expression: varchar('expression', { length: 80 }).notNull(),
    parts: json('parts').$type<DiceRollPart[]>().notNull(),
    total: int('total').notNull(),
    /** Прихований (План 55): бачать лише майстер і автор. */
    hidden: boolean('hidden').notNull().default(false),
    /** Крит чи провал за правилами системи на мить кидка. */
    outcome: mysqlEnum('outcome', ['crit', 'fail']),
    createdAt: datetime('created_at', { fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`),
  },
  (t) => [
    index('game_rolls_game_idx').on(t.gameId, t.id),
    index('game_rolls_created_idx').on(t.createdAt),
  ],
);
