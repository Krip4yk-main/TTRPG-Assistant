import { sql } from 'drizzle-orm';
import {
  bigint,
  datetime,
  index,
  int,
  mysqlEnum,
  mysqlTable,
  uniqueIndex,
} from 'drizzle-orm/mysql-core';
import { games } from './games.js';
import { gameSessions } from './sessions.js';
import { users } from './users.js';

const id = (name: string) => bigint(name, { mode: 'number', unsigned: true });

/**
 * «Покликати на заміну» (План 74): один виклик на сесію (UNIQUE `session_id`). Хто кликав і
 * скільки людей запрошено — для майстра й журналу; вибір кандидатів — `replacements.service.ts`.
 */
export const replacementCalls = mysqlTable(
  'replacement_calls',
  {
    id: id('id').autoincrement().primaryKey(),
    sessionId: id('session_id')
      .notNull()
      .references(() => gameSessions.id, { onDelete: 'cascade' }),
    gameId: id('game_id')
      .notNull()
      .references(() => games.id, { onDelete: 'cascade' }),
    calledBy: id('called_by').references(() => users.id, { onDelete: 'set null' }),
    invited: int('invited').notNull(),
    createdAt: datetime('created_at')
      .notNull()
      .default(sql`CURRENT_TIMESTAMP`),
  },
  (t) => [
    uniqueIndex('replacement_calls_session_uq').on(t.sessionId),
    index('replacement_calls_game_idx').on(t.gameId),
  ],
);

/**
 * Запрошення на заміну одній людині (за її згодою — категорія сповіщень `replacements`):
 * `pending` → `applied` (подала заявку) чи `declined` («Ні, дякую», «Більше не кликати»).
 */
export const replacementInvites = mysqlTable(
  'replacement_invites',
  {
    id: id('id').autoincrement().primaryKey(),
    callId: id('call_id')
      .notNull()
      .references(() => replacementCalls.id, { onDelete: 'cascade' }),
    userId: id('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    status: mysqlEnum('status', ['pending', 'applied', 'declined']).notNull().default('pending'),
    createdAt: datetime('created_at')
      .notNull()
      .default(sql`CURRENT_TIMESTAMP`),
    decidedAt: datetime('decided_at'),
  },
  (t) => [
    uniqueIndex('replacement_invites_call_user_uq').on(t.callId, t.userId),
    index('replacement_invites_user_idx').on(t.userId),
  ],
);
