import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  char,
  datetime,
  index,
  int,
  date,
  mysqlEnum,
  mysqlTable,
  varchar,
} from 'drizzle-orm/mysql-core';
import type { ChannelPostAction } from '@nri/shared';
import { games } from './games.js';

// drizzle-kit не вміє вантажити ESM-пакет @nri/shared: значення — тут, збіг — через `satisfies`.
const ACTIONS = ['send', 'edit', 'delete'] as const satisfies ChannelPostAction[];
export const CHANNEL_POST_STATES = ['pending', 'posted', 'removing', 'removed', 'failed'] as const;

const id = (name: string) => bigint(name, { mode: 'number', unsigned: true });

/**
 * Допис гри в Telegram-каналі (План 34): `pending` — чекає публікації, `posted` — у каналі (з
 * `dirty` — чекає правки), `removing` — чекає прибирання, `removed` — у каналі немає, `failed` —
 * спроби вичерпано (звірення повертає до роботи з `next_try_at`). Хеші — тексту, який має Telegram
 * (чи щойно отримав бот); `base_hash` — без рядка про місця.
 */
export const channelPosts = mysqlTable(
  'channel_posts',
  {
    gameId: id('game_id')
      .primaryKey()
      .references(() => games.id, { onDelete: 'cascade' }),
    /** Чат, де є допис (канал у налаштуваннях могли змінити). */
    chatId: varchar('chat_id', { length: 64 }),
    messageId: bigint('message_id', { mode: 'number' }),
    state: mysqlEnum('state', CHANNEL_POST_STATES).notNull().default('removed'),
    /** Вигляд допису в каналі: `photo` — картка гри з підписом, `text` — простий текст. */
    kind: mysqlEnum('kind', ['text', 'photo']).notNull().default('text'),
    /** Є що зробити боту. */
    dirty: boolean('dirty').notNull().default(false),
    contentHash: char('content_hash', { length: 64 }),
    baseHash: char('base_hash', { length: 64 }),
    /** `base_hash` останнього виданого боту тексту: після невдачі новий текст — нова спроба. */
    attemptHash: char('attempt_hash', { length: 64 }),
    /** Остання видана боту дія. */
    lastAction: mysqlEnum('last_action', ACTIONS),
    attempts: int('attempts').notNull().default(0),
    nextTryAt: datetime('next_try_at', { fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`),
    lockedUntil: datetime('locked_until', { fsp: 3 }),
    lastError: varchar('last_error', { length: 255 }),
    postedAt: datetime('posted_at', { fsp: 3 }),
    editedAt: datetime('edited_at', { fsp: 3 }),
    /** Скільки разів допис публікувався від `day_started_at` (добова межа майстра). */
    dayPosts: int('day_posts').notNull().default(0),
    dayStartedAt: datetime('day_started_at', { fsp: 3 }),
    /** Останнє звірення: черга обходу. */
    checkedAt: datetime('checked_at', { fsp: 3 }),
    updatedAt: datetime('updated_at', { fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`)
      .$onUpdate(() => new Date()),
  },
  (t) => [
    index('channel_posts_dirty_next_try_at_idx').on(t.dirty, t.nextTryAt),
    index('channel_posts_checked_at_idx').on(t.checkedAt),
  ],
);

export const CHANNEL_DIGEST_STATES = ['pending', 'posted', 'failed'] as const;

/**
 * Щотижнева добірка в каналі: рядок на тиждень (`week` — понеділок за Києвом). `pending` — чекає
 * бота (`next_try_at`, лок видачі), `posted` — у каналі, `failed` — спроби вичерпано чи відповідь
 * Telegram неясна (повтор міг би дати дубль).
 */
export const channelDigests = mysqlTable('channel_digests', {
  week: date('week', { mode: 'string' }).primaryKey(),
  state: mysqlEnum('state', CHANNEL_DIGEST_STATES).notNull().default('pending'),
  chatId: varchar('chat_id', { length: 64 }),
  messageId: bigint('message_id', { mode: 'number' }),
  attempts: int('attempts').notNull().default(0),
  nextTryAt: datetime('next_try_at', { fsp: 3 })
    .notNull()
    .default(sql`CURRENT_TIMESTAMP(3)`),
  lockedUntil: datetime('locked_until', { fsp: 3 }),
  lastError: varchar('last_error', { length: 255 }),
  postedAt: datetime('posted_at', { fsp: 3 }),
  createdAt: datetime('created_at', { fsp: 3 })
    .notNull()
    .default(sql`CURRENT_TIMESTAMP(3)`),
});
