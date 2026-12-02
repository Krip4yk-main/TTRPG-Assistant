import { bigint, datetime, int, mysqlTable } from 'drizzle-orm/mysql-core';
import { games } from './games.js';
import { users } from './users.js';

const id = (name: string) => bigint(name, { mode: 'number', unsigned: true });

/**
 * Кубики людини для ачівок (План 55): кидки стираються через 30 днів, а лічильники лишаються до
 * стирання акаунта. `counted` — зараховані кидки (поруч із сесією гри, де є ще хтось);
 * `sides_mask` — біти `DICE_BAG`, кинуті в зарахованих кидках; решта — коли вперше.
 */
export const userDiceStats = mysqlTable('user_dice_stats', {
  userId: id('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  firstAt: datetime('first_at').notNull(),
  counted: int('counted').notNull().default(0),
  sidesMask: int('sides_mask').notNull().default(0),
  bagAt: datetime('bag_at'),
  hundredAt: datetime('hundred_at'),
  critAt: datetime('crit_at'),
  failAt: datetime('fail_at'),
  oddsAt: datetime('odds_at'),
  /** Крит одразу після провалу, навпаки, три крити поспіль (кидки людини в одній грі). */
  riseAt: datetime('rise_at'),
  fallAt: datetime('fall_at'),
  streakAt: datetime('streak_at'),
});

/** Коли адміністрацію востаннє сповіщено про підозрілі кидки гри (не частіше, ніж раз на 7 днів). */
export const diceAlerts = mysqlTable('dice_alerts', {
  gameId: id('game_id')
    .primaryKey()
    .references(() => games.id, { onDelete: 'cascade' }),
  alertedAt: datetime('alerted_at').notNull(),
});
