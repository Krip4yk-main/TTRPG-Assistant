import { and, asc, eq, isNotNull, isNull, lte, notExists, or, sql } from 'drizzle-orm';
import { BAN_WIPE_AFTER_APPEAL_DAYS, BAN_WIPE_DAYS } from '@nri/shared';
import type { AppDeps } from '../app.js';
import type { Tx } from '../applications/applications.rules.js';
import type { Db } from '../db/client.js';
import { isTransientDbError } from '../db/errors.js';
import { sanctionAppeals, sanctions, users } from '../db/schema/index.js';
import { AppError } from '../http/errors.js';
import { logger } from '../lib/logger.js';
import {
  createNotification,
  emitNotificationsNew,
} from '../notifications/notifications.service.js';
import { removeBannedAccount } from '../users/users.service.js';
import { banWipeAt, wipePlan, type BanRow } from './ban-wipe.rules.js';
import { writeLog } from './log.js';
import { activeAt } from './sanctions.enforce.js';

export const BAN_WIPE_JOB = 'moderation.ban_wipe';
export const BAN_WIPE_EVERY_MS = 3_600_000;
/** Стертих за прогін щонайбільше: незворотна дія йде малими пачками. */
export const BAN_WIPE_PER_RUN = 20;
const BATCH = 200;
const DAY_MS = 86_400_000;

type DbLike = Db | Tx;

/** Чинні бани людини (звичайне читання). */
export async function activeBans(q: DbLike, userId: number, now: Date): Promise<BanRow[]> {
  return q
    .select({
      startsAt: sanctions.startsAt,
      endsAt: sanctions.endsAt,
      wipeNotifiedAt: sanctions.wipeNotifiedAt,
      appealStatus: sanctionAppeals.status,
      appealDecidedAt: sanctionAppeals.decidedAt,
    })
    .from(sanctions)
    .leftJoin(sanctionAppeals, eq(sanctionAppeals.sanctionId, sanctions.id))
    .where(and(eq(sanctions.userId, userId), eq(sanctions.type, 'global_ban'), activeAt(now)));
}

const permanentBan = (now: Date) =>
  and(eq(sanctions.type, 'global_ban'), isNull(sanctions.endsAt), activeAt(now));

/** Акаунт, у якому ще є що стирати (SQL-відповідник `isErased`). */
const NOT_ERASED = or(
  eq(users.status, 'active'),
  and(
    eq(users.status, 'deleted'),
    or(isNotNull(users.birthDate), isNotNull(users.deletedNickname)),
  ),
);
const WIPEABLE = and(eq(users.isBanned, true), eq(users.role, 'user'), NOT_ERASED);

/**
 * Попереджає тих, кому про стирання ще не казали (бани до Плану 38, системні, накладені
 * видаленому): строк рахується від цього моменту. Видаленому сповіщення немає — дату покаже екран
 * бану.
 */
export async function sendWipeNotices(
  deps: Pick<AppDeps, 'db' | 'env'> & Partial<Pick<AppDeps, 'realtime'>>,
  now: Date,
): Promise<number> {
  const due = await deps.db
    .select({ id: sanctions.id, userId: sanctions.userId })
    .from(sanctions)
    .innerJoin(users, eq(users.id, sanctions.userId))
    .where(and(permanentBan(now), isNull(sanctions.wipeNotifiedAt), WIPEABLE))
    .orderBy(asc(sanctions.id))
    .limit(BATCH);
  let sent = 0;
  let failure: unknown;
  for (const { id, userId } of due) {
    try {
      const done = await deps.db.transaction(async (tx) => {
        // Порядок як у зняття: користувач → санкція.
        const [u] = await tx
          .select({ isBanned: users.isBanned, role: users.role })
          .from(users)
          .where(eq(users.id, userId))
          .for('update');
        if (!u?.isBanned || u.role !== 'user') return null;
        const [s] = await tx
          .select()
          .from(sanctions)
          .where(and(eq(sanctions.id, id), permanentBan(now), isNull(sanctions.wipeNotifiedAt)))
          .for('update');
        if (!s) return null;
        await tx.update(sanctions).set({ wipeNotifiedAt: now }).where(eq(sanctions.id, id));
        const row = await createNotification(deps, tx, {
          userId,
          type: 'sanction.imposed',
          category: 'moderation',
          params: {
            sanctionType: s.type,
            endsAt: null,
            reason: s.reason,
            wipeAt: banWipeAt({ startsAt: s.startsAt, wipeNotifiedAt: now })!.toISOString(),
            reminder: true,
          },
          entityType: 'sanction',
          entityId: id,
        });
        return { row };
      });
      if (!done) continue;
      sent++;
      if (done.row) emitNotificationsNew(deps, [done.row]);
    } catch (err) {
      logger.error({ err }, `ban wipe: notice for sanction ${id} failed`);
      if (isTransientDbError(err)) failure ??= err;
    }
  }
  if (failure) throw failure;
  return sent;
}

/**
 * Стирає акаунти, чий строк минув. Остаточне рішення — під X рядка користувача: зняття бану,
 * накладення й апеляція (через FK вставки) блокують його ж, тож звичайне читання після нього
 * свіже; рішення за апеляцією, ще не закомічене, видно як `pending` — стирання зачекає.
 */
export async function wipeBannedAccounts(
  deps: AppDeps,
  now: Date,
  maxPerRun = BAN_WIPE_PER_RUN,
): Promise<number> {
  const cutoff = new Date(now.getTime() - BAN_WIPE_DAYS * DAY_MS);
  const decidedBefore = new Date(now.getTime() - BAN_WIPE_AFTER_APPEAL_DAYS * DAY_MS);
  const due = await deps.db
    .selectDistinct({ userId: sanctions.userId })
    .from(sanctions)
    .innerJoin(users, eq(users.id, sanctions.userId))
    .leftJoin(sanctionAppeals, eq(sanctionAppeals.sanctionId, sanctions.id))
    .where(
      and(
        permanentBan(now),
        lte(sanctions.startsAt, cutoff),
        lte(sanctions.wipeNotifiedAt, cutoff),
        or(
          isNull(sanctionAppeals.id),
          and(
            eq(sanctionAppeals.status, 'rejected'),
            lte(sanctionAppeals.decidedAt, decidedBefore),
          ),
        ),
        WIPEABLE,
      ),
    )
    .orderBy(asc(sanctions.userId))
    .limit(BATCH);
  let wiped = 0;
  let failure: unknown;
  for (const { userId } of due) {
    if (wiped >= maxPerRun) break;
    try {
      await removeBannedAccount(deps, 'erase', {
        userId,
        system: true,
        guard: async (tx, u) => {
          const { at } = wipePlan(u.role, await activeBans(tx, userId, now));
          if (!at || at > now) throw new AppError(409, 'SANCTION_NOT_ACTIVE');
          await writeLog(tx, {
            actorId: null,
            action: 'account.ban_wipe',
            targetType: 'user',
            targetId: userId,
            meta: { wipeAt: at.toISOString() },
          });
        },
      });
      wiped++;
    } catch (err) {
      // Стан змінився, доки чекали (розбан, апеляція, уже стерто) — не помилка.
      if (err instanceof AppError) continue;
      logger.error({ err }, `ban wipe: user ${userId} failed`);
      if (isTransientDbError(err)) failure ??= err;
    }
  }
  if (wiped) logger.info({ wiped }, 'ban wipe: accounts erased');
  if (failure) throw failure;
  return wiped;
}

/** Щогодини: попередження, потім стирання (щойно попереджені — не раніше ніж через 30 днів). */
export async function runBanWipe(deps: AppDeps, now: Date = new Date()): Promise<void> {
  await sendWipeNotices(deps, now);
  await wipeBannedAccounts(deps, now);
}

export type BanWipeState =
  'due' | 'waiting' | 'notice_pending' | 'appeal_open' | 'staff' | 'flag_only';

export interface BanWipeReportRow {
  userId: number;
  startsAt: Date | null;
  wipeNotifiedAt: Date | null;
  wipeAt: Date | null;
  state: BanWipeState;
}

/** Звіт без змін: хто й коли буде стертий (лише id і дати). */
export async function banWipeReport(db: Db, now: Date = new Date()): Promise<BanWipeReportRow[]> {
  const people = await db
    .selectDistinct({ userId: users.id, role: users.role })
    .from(users)
    .innerJoin(sanctions, eq(sanctions.userId, users.id))
    .where(and(permanentBan(now), eq(users.isBanned, true), NOT_ERASED))
    .orderBy(asc(users.id));
  const out: BanWipeReportRow[] = [];
  for (const { userId, role } of people) {
    const bans = await activeBans(db, userId, now);
    const { at, paused } = wipePlan(role, bans);
    let state: BanWipeState = 'waiting';
    if (role !== 'user') state = 'staff';
    else if (paused) state = 'appeal_open';
    else if (!at) state = 'notice_pending';
    else if (at <= now) state = 'due';
    const ban = bans.find((b) => b.endsAt === null);
    out.push({
      userId,
      startsAt: ban?.startsAt ?? null,
      wipeNotifiedAt: ban?.wipeNotifiedAt ?? null,
      wipeAt: at,
      state,
    });
  }
  // Бан лише прапорцем: початку немає, тож і строку — доки апеляція не створить санкцію.
  const unlifted = db
    .select({ x: sql`1` })
    .from(sanctions)
    .where(
      and(
        eq(sanctions.userId, users.id),
        eq(sanctions.type, 'global_ban'),
        isNull(sanctions.liftedAt),
      ),
    );
  const flagOnly = await db
    .select({ userId: users.id })
    .from(users)
    .where(and(eq(users.isBanned, true), NOT_ERASED, notExists(unlifted)))
    .orderBy(asc(users.id));
  for (const { userId } of flagOnly) {
    out.push({ userId, startsAt: null, wipeNotifiedAt: null, wipeAt: null, state: 'flag_only' });
  }
  return out;
}
