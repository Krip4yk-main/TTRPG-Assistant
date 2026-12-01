import { sql } from 'drizzle-orm';
import { bigint, datetime, index, mysqlTable, primaryKey } from 'drizzle-orm/mysql-core';
import { games } from './games.js';
import { users } from './users.js';

const id = (name: string) => bigint(name, { mode: 'number', unsigned: true });

/**
 * «Хочу зіграти ще»: людина, що грала в завершеній грі, просить майстра про наступну. Бачить лише
 * майстер; сповіщення — раз, коли він опублікує копію цієї гри.
 */
export const playAgain = mysqlTable(
  'play_again',
  {
    userId: id('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    gameId: id('game_id')
      .notNull()
      .references(() => games.id, { onDelete: 'cascade' }),
    createdAt: datetime('created_at')
      .notNull()
      .default(sql`CURRENT_TIMESTAMP`),
    notifiedAt: datetime('notified_at'),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.gameId] }),
    index('play_again_game_id_idx').on(t.gameId),
  ],
);
