import { sql } from 'drizzle-orm';
import {
  bigint,
  char,
  check,
  datetime,
  index,
  int,
  json,
  mysqlEnum,
  mysqlTable,
  text,
  uniqueIndex,
  varchar,
} from 'drizzle-orm/mysql-core';
import type { AnyMySqlColumn } from 'drizzle-orm/mysql-core';
import type {
  ComplaintReason,
  ComplaintStatus,
  GameContentPart,
  GuestReportReason,
  GuestReportStatus,
  SanctionAppealStatus,
  SanctionType,
} from '@nri/shared';
import { games } from './games.js';
import { users } from './users.js';

// drizzle-kit не вміє вантажити ESM-пакет @nri/shared: значення — тут, збіг — через `satisfies`.
const COMPLAINT_REASONS = [
  'scam',
  'harassment',
  'no_show',
  'agreement_violation',
  'inappropriate_content',
  'other',
  'minor_threat',
  'copyright',
] as const satisfies ComplaintReason[];
const CONTENT_PARTS = ['cover', 'description'] as const satisfies GameContentPart[];
const GUEST_REASONS = [
  'copyright',
  'minor_threat',
  'inappropriate_content',
  'privacy',
  'other',
] as const satisfies GuestReportReason[];
const GUEST_STATUSES = ['new', 'processed'] as const satisfies GuestReportStatus[];
const COMPLAINT_STATUSES = ['new', 'dismissed', 'actioned'] as const satisfies ComplaintStatus[];
const SANCTION_TYPES = [
  'warning',
  'application_limit',
  'no_paid_apply',
  'no_paid_create',
  'global_ban',
] as const satisfies SanctionType[];
const APPEAL_STATUSES = [
  'pending',
  'accepted',
  'rejected',
] as const satisfies SanctionAppealStatus[];

const id = (name: string) => bigint(name, { mode: 'number', unsigned: true });
const createdAt = () =>
  datetime('created_at', { fsp: 3 })
    .notNull()
    .default(sql`CURRENT_TIMESTAMP(3)`);
/** Посилання на персонал/учасника, що не має зникати разом із ним (журнал): SET NULL. */
const staffRef = (name: string) => id(name).references(() => users.id, { onDelete: 'set null' });

/**
 * Скарги на людину або гру (рівно одна ціль — CHECK). FK цілей без дій (MySQL забороняє
 * CASCADE/SET NULL для колонок у CHECK); користувачі й ігри не видаляються фізично, окрім
 * `pending`-акаунтів, на які скаржитись неможливо.
 */
export const complaints = mysqlTable(
  'complaints',
  {
    id: id('id').autoincrement().primaryKey(),
    reporterId: id('reporter_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    targetUserId: id('target_user_id').references(() => users.id),
    targetGameId: id('target_game_id').references(() => games.id),
    reason: mysqlEnum('reason', COMPLAINT_REASONS).notNull(),
    message: varchar('message', { length: 2000 }).notNull().default(''),
    status: mysqlEnum('status', COMPLAINT_STATUSES).notNull().default('new'),
    resolvedBy: staffRef('resolved_by'),
    resolvedAt: datetime('resolved_at', { fsp: 3 }),
    sanctionId: id('sanction_id').references((): AnyMySqlColumn => sanctions.id, {
      onDelete: 'set null',
    }),
    /** Відповідь адміністрації скаржнику (План 63); бачить лише скаржник на «Моїх зверненнях». */
    reply: varchar('reply', { length: 2000 }),
    repliedAt: datetime('replied_at', { fsp: 3 }),
    createdAt: createdAt(),
  },
  (t) => [
    index('complaints_status_id_idx').on(t.status, t.id),
    index('complaints_target_user_id_idx').on(t.targetUserId),
    index('complaints_target_game_id_idx').on(t.targetGameId),
    check(
      'complaints_one_target_ck',
      sql`(${t.targetUserId} IS NULL) <> (${t.targetGameId} IS NULL)`,
    ),
  ],
);

/**
 * Санкції. `ends_at` NULL — назавжди; чинна, якщо `lifted_at` NULL і (`ends_at` NULL або
 * `ends_at` > now). `imposed_by`/`lifted_by` NULL — система (міграція, задача строків).
 */
export const sanctions = mysqlTable(
  'sanctions',
  {
    id: id('id').autoincrement().primaryKey(),
    userId: id('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    type: mysqlEnum('type', SANCTION_TYPES).notNull(),
    reason: varchar('reason', { length: 2000 }).notNull(),
    imposedBy: staffRef('imposed_by'),
    startsAt: datetime('starts_at', { fsp: 3 }).notNull(),
    endsAt: datetime('ends_at', { fsp: 3 }),
    liftedAt: datetime('lifted_at', { fsp: 3 }),
    liftedBy: staffRef('lifted_by'),
    /**
     * Постійний бан: від коли рахуються 30 днів попередження про стирання даних (План 38) —
     * доставлено в Telegram, доставити неможливо або Telegram немає. NULL — стирання немає.
     */
    wipeNotifiedAt: datetime('wipe_notified_at', { fsp: 3 }),
    /** Сповіщення-попередження в черзі Telegram, доставки якого чекає строк. */
    wipeNoticeId: id('wipe_notice_id'),
    /** `users.ban_epoch` попередження: інший період бану — попередити знову. */
    wipeBanEpoch: int('wipe_ban_epoch'),
    complaintId: id('complaint_id').references((): AnyMySqlColumn => complaints.id, {
      onDelete: 'set null',
    }),
    createdAt: createdAt(),
  },
  (t) => [index('sanctions_user_type_ends_idx').on(t.userId, t.type, t.endsAt)],
);

/** Апеляції на санкції: одна на санкцію. */
export const sanctionAppeals = mysqlTable(
  'sanction_appeals',
  {
    id: id('id').autoincrement().primaryKey(),
    sanctionId: id('sanction_id')
      .notNull()
      .unique('sanction_appeals_sanction_id_uq')
      .references(() => sanctions.id, { onDelete: 'cascade' }),
    userId: id('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    message: varchar('message', { length: 2000 }).notNull(),
    status: mysqlEnum('status', APPEAL_STATUSES).notNull().default('pending'),
    decidedBy: staffRef('decided_by'),
    decidedAt: datetime('decided_at', { fsp: 3 }),
    decisionNote: varchar('decision_note', { length: 2000 }),
    createdAt: createdAt(),
  },
  (t) => [index('sanction_appeals_status_id_idx').on(t.status, t.id)],
);

/**
 * Журнал дій адміністрації — лише додавання. `actor_id` NULL — система. `target_type` —
 * `user` | `complaint` | `sanction` | `appeal` | `rating` | `game`.
 */
export const moderationLog = mysqlTable(
  'moderation_log',
  {
    id: id('id').autoincrement().primaryKey(),
    actorId: staffRef('actor_id'),
    action: varchar('action', { length: 64 }).notNull(),
    targetType: varchar('target_type', { length: 32 }).notNull(),
    targetId: id('target_id').notNull(),
    reason: varchar('reason', { length: 2000 }),
    meta: json('meta').$type<Record<string, unknown>>(),
    createdAt: createdAt(),
  },
  (t) => [
    index('moderation_log_target_idx').on(t.targetType, t.targetId),
    index('moderation_log_actor_id_idx').on(t.actorId),
  ],
);

/**
 * Щоденне зведення скарг: хто й за яку київську дату (`YYYY-MM-DD`) уже отримав зведення.
 * UNIQUE(user_id, digest_date) — повторний чи паралельний прогін не дублює.
 */
export const moderationDigestLog = mysqlTable(
  'moderation_digest_log',
  {
    id: id('id').autoincrement().primaryKey(),
    userId: id('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    digestDate: char('digest_date', { length: 10 }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('moderation_digest_log_user_date_uq').on(t.userId, t.digestDate)],
);

/**
 * Що персонал прибрав із гри за скаргою: саме значення — щоб повернути й не дати додати те саме.
 * `restored_at` NULL — досі прибрано.
 */
export const gameTakedowns = mysqlTable(
  'game_takedowns',
  {
    id: id('id').autoincrement().primaryKey(),
    gameId: id('game_id')
      .notNull()
      .references(() => games.id, { onDelete: 'cascade' }),
    part: mysqlEnum('part', CONTENT_PARTS).notNull(),
    value: text('value').notNull(),
    reason: varchar('reason', { length: 2000 }).notNull(),
    removedBy: staffRef('removed_by'),
    createdAt: createdAt(),
    restoredAt: datetime('restored_at', { fsp: 3 }),
    restoredBy: staffRef('restored_by'),
  },
  (t) => [index('game_takedowns_game_idx').on(t.gameId, t.part)],
);

/** Звернення без акаунта (форма /report). */
export const guestReports = mysqlTable(
  'guest_reports',
  {
    id: id('id').autoincrement().primaryKey(),
    reason: mysqlEnum('reason', GUEST_REASONS).notNull(),
    pageUrl: varchar('page_url', { length: 512 }).notNull(),
    message: varchar('message', { length: 2000 }).notNull(),
    contact: varchar('contact', { length: 255 }).notNull(),
    status: mysqlEnum('status', GUEST_STATUSES).notNull().default('new'),
    processedBy: staffRef('processed_by'),
    processedAt: datetime('processed_at', { fsp: 3 }),
    note: varchar('note', { length: 2000 }),
    createdAt: createdAt(),
  },
  (t) => [index('guest_reports_status_id_idx').on(t.status, t.id)],
);
