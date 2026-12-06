import { and, asc, desc, eq, isNotNull, isNull, ne, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/mysql-core';
import {
  coGmInputSchema,
  leaveGameInputSchema,
  LEFT_MEMBERS_LIMIT,
  type BlacklistEntryDto,
  type GameBanDto,
  type LeftMemberDto,
  type MemberDto,
} from '@nri/shared';
import type { AppDeps } from '../app.js';
import {
  cancelPendingOfUser,
  insertBlock,
  lockUser,
  type Tx,
} from '../applications/applications.rules.js';
import {
  calendarPinnedGames,
  gameBans,
  gameMembers,
  games,
  gmBlacklist,
  users,
} from '../db/schema/index.js';
import { logEvent } from '../events/events.service.js';
import { isHiddenFromNonGm } from '../games/games.visibility.js';
import { assertLiveUser } from '../users/live-account.js';
import { AppError } from '../http/errors.js';
import { applicationsChanged, membersChanged } from '../realtime/game-rooms.js';
import {
  createOptionalNotification,
  emitNotificationsNew,
} from '../notifications/notifications.service.js';
import { syncChannelPost } from '../telegram-channel/channel.service.js';

type GameRow = typeof games.$inferSelect;
type UserRow = typeof users.$inferSelect;

/** Учасниками керують, поки гра набирає або йде. */
/** Склад можна змінювати (вихід, виключення, бан) і під час паузи кампейну. */
const isRunning = (g: GameRow): boolean =>
  g.status === 'recruiting' || g.status === 'started' || g.status === 'paused';

async function findGame(deps: AppDeps, gameId: number): Promise<GameRow> {
  const [g] = await deps.db.select().from(games).where(eq(games.id, gameId));
  if (!g) throw new AppError(404, 'NOT_FOUND');
  return g;
}

/** Гра, видима глядачеві: прихована від не-майстра → 404. */
function assertVisible(g: GameRow, userId: number): void {
  if (g.gmUserId !== userId && isHiddenFromNonGm(g)) throw new AppError(404, 'NOT_FOUND');
}

/** Гра, якою керує майстер: прихована чужа → 404, інша чужа → 403. */
function assertGm(g: GameRow, userId: number): void {
  assertVisible(g, userId);
  if (g.gmUserId !== userId) throw new AppError(403, 'FORBIDDEN');
}

/** Завершене членство знімає ручне закріплення гри в календарі. */
async function unpinGame(tx: Tx, userId: number, gameId: number): Promise<void> {
  await tx
    .delete(calendarPinnedGames)
    .where(and(eq(calendarPinnedGames.userId, userId), eq(calendarPinnedGames.gameId, gameId)));
}

async function activeMembership(tx: Tx | AppDeps['db'], gameId: number, userId: number) {
  const [m] = await tx
    .select()
    .from(gameMembers)
    .where(
      and(
        eq(gameMembers.gameId, gameId),
        eq(gameMembers.userId, userId),
        isNull(gameMembers.leftAt),
      ),
    );
  return m ?? null;
}

/** Живий (не видалений) користувач за публічним id; інакше 404. */
async function userByPublicId(deps: AppDeps, publicId: string): Promise<UserRow> {
  const [u] = await deps.db.select().from(users).where(eq(users.publicId, publicId));
  if (!u || u.status === 'deleted') throw new AppError(404, 'NOT_FOUND');
  return u;
}

/** Рядок гри під X-блокуванням (порядок: гра → користувач → заявки/членства). */
async function lockGameX(tx: Tx, gameId: number): Promise<GameRow> {
  const [g] = await tx.select().from(games).where(eq(games.id, gameId)).for('update');
  if (!g) throw new AppError(404, 'NOT_FOUND');
  return g;
}

// ---------- склад ----------

/** Склад гри — майстру й активним учасникам; іншим (зокрема колишнім) — 403. */
export async function listMembers(
  deps: AppDeps,
  userId: number,
  gameId: number,
): Promise<MemberDto[]> {
  const g = await findGame(deps, gameId);
  assertVisible(g, userId);
  if (g.gmUserId !== userId && !(await activeMembership(deps.db, gameId, userId))) {
    throw new AppError(403, 'NOT_A_MEMBER');
  }
  const rows = await deps.db
    .select({
      publicId: users.publicId,
      nickname: users.nickname,
      avatarUrl: users.avatarUrl,
      joinedAt: gameMembers.joinedAt,
      briefingDue: gameMembers.briefingDue,
      role: gameMembers.role,
    })
    .from(gameMembers)
    .innerJoin(users, eq(users.id, gameMembers.userId))
    .where(and(eq(gameMembers.gameId, gameId), isNull(gameMembers.leftAt)))
    .orderBy(asc(gameMembers.joinedAt), asc(gameMembers.id));
  const gm = g.gmUserId === userId;
  return rows.map(({ briefingDue, role, ...r }) => ({
    ...r,
    joinedAt: r.joinedAt.toISOString(),
    ...(role === 'co_gm' ? { coGm: true as const } : {}),
    ...(gm && briefingDue ? { briefingDue: true as const } : {}),
  }));
}

/**
 * Співмайстер (План 70): майстер позначає одного активного учасника (`on`) — попередній
 * співмайстер стає звичайним гравцем; `off` знімає роль. Гра має набирати, йти чи бути на паузі.
 * Новому співмайстрові — сповіщення `member.co_gm` (категорія `members`).
 */
export async function setCoGm(
  deps: AppDeps,
  gmUserId: number,
  gameId: number,
  publicId: string,
  body: unknown,
): Promise<void> {
  const { on } = coGmInputSchema.parse(body);
  const g = await findGame(deps, gameId);
  assertGm(g, gmUserId);
  if (!isRunning(g)) throw new AppError(409, 'GAME_INVALID_TRANSITION');
  const u = await userByPublicId(deps, publicId);
  const created = await deps.db.transaction(async (tx) => {
    const game = await lockGameX(tx, gameId);
    const m = await activeMembership(tx, gameId, u.id);
    if (!m) throw new AppError(404, 'NOT_A_MEMBER');
    if ((m.role === 'co_gm') === on) return null;
    if (on) {
      await tx
        .update(gameMembers)
        .set({ role: 'player' })
        .where(and(eq(gameMembers.gameId, gameId), eq(gameMembers.role, 'co_gm')));
    }
    await tx
      .update(gameMembers)
      .set({ role: on ? 'co_gm' : 'player' })
      .where(eq(gameMembers.id, m.id));
    await logEvent(tx, {
      type: on ? 'member.co_gm_set' : 'member.co_gm_unset',
      userId: gmUserId,
      entityType: 'game',
      entityId: gameId,
      payload: { memberId: u.id },
    });
    if (!on || u.status !== 'active' || u.isBanned) return null;
    return createOptionalNotification(deps, tx, {
      userId: u.id,
      type: 'member.co_gm',
      category: 'members',
      params: { gameId, gameTitle: game.title },
      entityType: 'game',
      entityId: gameId,
    });
  });
  if (created) emitNotificationsNew(deps, [created]);
  membersChanged(deps, gameId);
}

/** Майстер розповів новому гравцеві, що було раніше: підказку прибрано (повтор — те саме). */
export async function markBriefed(
  deps: AppDeps,
  gmUserId: number,
  gameId: number,
  publicId: string,
): Promise<void> {
  const g = await findGame(deps, gameId);
  assertGm(g, gmUserId);
  const u = await userByPublicId(deps, publicId);
  await deps.db
    .update(gameMembers)
    .set({ briefingDue: false })
    .where(
      and(eq(gameMembers.gameId, gameId), eq(gameMembers.userId, u.id), isNull(gameMembers.leftAt)),
    );
}

/**
 * Хто вийшов із гри сам, із поясненням для майстра — лише майстру цієї гри, новіші першими
 * (останні `LEFT_MEMBERS_LIMIT`). Виключених, забанених (зокрема адміністрацією) і видалених тут
 * немає: список їх не називає, але й не повний — відсутність пояснення може натякати на бан чи
 * видалення акаунта. `leave_note_admin` не читається взагалі.
 */
export async function listLeftMembers(
  deps: AppDeps,
  gmUserId: number,
  gameId: number,
): Promise<LeftMemberDto[]> {
  assertGm(await findGame(deps, gameId), gmUserId);
  const current = alias(gameMembers, 'current_membership');
  const rows = await deps.db
    .select({
      id: gameMembers.id,
      publicId: users.publicId,
      nickname: users.nickname,
      avatarUrl: users.avatarUrl,
      leftAt: gameMembers.leftAt,
      note: gameMembers.leaveNoteGm,
      returned: sql<number>`${current.id} IS NOT NULL`,
    })
    .from(gameMembers)
    .innerJoin(users, eq(users.id, gameMembers.userId))
    .leftJoin(
      current,
      and(
        eq(current.gameId, gameMembers.gameId),
        eq(current.userId, gameMembers.userId),
        isNull(current.leftAt),
      ),
    )
    .where(
      and(
        eq(gameMembers.gameId, gameId),
        eq(gameMembers.leftReason, 'left'),
        isNotNull(gameMembers.leftAt),
        isNotNull(gameMembers.leaveNoteGm),
        ne(users.status, 'deleted'),
      ),
    )
    .orderBy(desc(gameMembers.leftAt), desc(gameMembers.id))
    .limit(LEFT_MEMBERS_LIMIT);
  return rows.map((r) => ({
    ...r,
    leftAt: r.leftAt!.toISOString(),
    note: r.note!,
    returned: Boolean(Number(r.returned)),
  }));
}

// ---------- вихід ----------

/** Вихід учасника: «для майстра» ≥ 10 символів; «для адміністрації» за замовчуванням — те саме. */
export async function leaveGame(
  deps: AppDeps,
  userId: number,
  gameId: number,
  body: unknown,
): Promise<void> {
  const input = leaveGameInputSchema.parse(body);
  const g0 = await findGame(deps, gameId);
  assertVisible(g0, userId);
  await deps.db.transaction(async (tx) => {
    const [g] = await tx.select().from(games).where(eq(games.id, gameId)).for('share');
    if (!g) throw new AppError(404, 'NOT_FOUND');
    const m = await activeMembership(tx, gameId, userId);
    if (!m) throw new AppError(403, 'NOT_A_MEMBER');
    if (!isRunning(g)) throw new AppError(409, 'GAME_INVALID_TRANSITION');
    const [res] = await tx
      .update(gameMembers)
      .set({
        leftAt: new Date(),
        leftReason: 'left',
        leaveNoteGm: input.noteForGm,
        leaveNoteAdmin: input.noteForAdmin,
      })
      .where(and(eq(gameMembers.id, m.id), isNull(gameMembers.leftAt)));
    if (res.affectedRows === 0) throw new AppError(403, 'NOT_A_MEMBER');
    await unpinGame(tx, userId, gameId);
  });
  await logEvent(deps.db, {
    type: 'member.left',
    userId,
    entityType: 'game',
    entityId: gameId,
    payload: { gameId },
  });
  membersChanged(deps, gameId, [userId]);
  await syncChannelPost(deps, gameId);
}

// ---------- дії майстра ----------

/** «Виключити»: членство завершується (`kicked`); гравець може подати заявку знову. */
export async function kickMember(
  deps: AppDeps,
  gmUserId: number,
  gameId: number,
  publicId: string,
): Promise<void> {
  assertGm(await findGame(deps, gameId), gmUserId);
  const target = await userByPublicId(deps, publicId);
  await deps.db.transaction(async (tx) => {
    const g = await lockGameX(tx, gameId);
    if (!isRunning(g)) throw new AppError(409, 'GAME_INVALID_TRANSITION');
    const [res] = await tx
      .update(gameMembers)
      .set({ leftAt: new Date(), leftReason: 'kicked' })
      .where(
        and(
          eq(gameMembers.gameId, gameId),
          eq(gameMembers.userId, target.id),
          isNull(gameMembers.leftAt),
        ),
      );
    if (res.affectedRows === 0) throw new AppError(404, 'NOT_FOUND');
    await unpinGame(tx, target.id, gameId);
  });
  await logEvent(deps.db, {
    type: 'member.kicked',
    userId: gmUserId,
    entityType: 'game',
    entityId: gameId,
    payload: { gameId, memberId: target.id },
  });
  membersChanged(deps, gameId, [target.id]);
  await syncChannelPost(deps, gameId);
}

/**
 * «Забанити в цій грі»: запис у `game_bans` (блокує нові заявки), активне членство
 * завершується (`banned`), `pending`-заявка скасовується (`banned`). Рядок гри — під
 * X-блокуванням, а затвердження бере на нього FOR SHARE і перевіряє `game_bans`, тож
 * забанений не стане учасником через паралельне затвердження. Бан можливий і для
 * не-учасника (наприклад, автора заявки).
 */
export async function banMember(
  deps: AppDeps,
  gmUserId: number,
  gameId: number,
  publicId: string,
): Promise<void> {
  assertGm(await findGame(deps, gameId), gmUserId);
  const target = await userByPublicId(deps, publicId);
  if (target.id === gmUserId) throw new AppError(400, 'VALIDATION');
  const now = new Date();
  const { banned, wasMember, cancelled } = await deps.db.transaction(async (tx) => {
    const g = await lockGameX(tx, gameId);
    if (!isRunning(g)) throw new AppError(409, 'GAME_INVALID_TRANSITION');
    const [ins] = await tx.insert(gameBans).ignore().values({ gameId, userId: target.id });
    const [res] = await tx
      .update(gameMembers)
      .set({ leftAt: now, leftReason: 'banned' })
      .where(
        and(
          eq(gameMembers.gameId, gameId),
          eq(gameMembers.userId, target.id),
          isNull(gameMembers.leftAt),
        ),
      );
    const cancelled = await cancelPendingOfUser(tx, gameId, target.id, 'banned', now);
    await unpinGame(tx, target.id, gameId);
    return { banned: ins.affectedRows > 0, wasMember: res.affectedRows > 0, cancelled };
  });
  // Повторний бан (рядок уже був) нічого не змінює — без події, тож і без сповіщення.
  if (!banned && !wasMember && cancelled.length === 0) return;
  await logEvent(deps.db, {
    type: 'member.banned',
    userId: gmUserId,
    entityType: 'game',
    entityId: gameId,
    payload: {
      gameId,
      memberId: target.id,
      wasMember,
      cancelledApplicationIds: cancelled.map((c) => c.id),
    },
  });
  if (wasMember) membersChanged(deps, gameId, [target.id]);
  if (wasMember) await syncChannelPost(deps, gameId);
  if (cancelled.length) applicationsChanged(deps, gameId, [gmUserId, target.id]);
}

/** Заблоковані в грі — лише майстру цієї гри, новіші першими. */
export async function listGameBans(
  deps: AppDeps,
  gmUserId: number,
  gameId: number,
): Promise<GameBanDto[]> {
  assertGm(await findGame(deps, gameId), gmUserId);
  const rows = await deps.db
    .select({
      publicId: users.publicId,
      nickname: users.nickname,
      avatarUrl: users.avatarUrl,
      createdAt: gameBans.createdAt,
    })
    .from(gameBans)
    .innerJoin(users, eq(users.id, gameBans.userId))
    .where(eq(gameBans.gameId, gameId))
    .orderBy(desc(gameBans.createdAt), desc(gameBans.userId));
  return rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() }));
}

/**
 * Зняти бан у грі (з видаленого — теж можна). Людина лише знову може подати заявку: ні членство,
 * ні скасована чи відхилена заявка не повертаються, і її не сповіщають.
 */
export async function unbanMember(
  deps: AppDeps,
  gmUserId: number,
  gameId: number,
  publicId: string,
): Promise<void> {
  assertGm(await findGame(deps, gameId), gmUserId);
  const [u] = await deps.db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.publicId, publicId));
  if (!u) throw new AppError(404, 'NOT_FOUND');
  const [res] = await deps.db
    .delete(gameBans)
    .where(and(eq(gameBans.gameId, gameId), eq(gameBans.userId, u.id)));
  if (res.affectedRows === 0) throw new AppError(404, 'NOT_FOUND');
  await logEvent(deps.db, {
    type: 'member.unbanned',
    userId: gmUserId,
    entityType: 'game',
    entityId: gameId,
    payload: { gameId, memberId: u.id },
  });
}

// ---------- список блокувань (загальний; `gm_blacklist`) ----------

export async function listBlacklist(deps: AppDeps, gmUserId: number): Promise<BlacklistEntryDto[]> {
  const rows = await deps.db
    .select({
      publicId: users.publicId,
      nickname: users.nickname,
      avatarUrl: users.avatarUrl,
      createdAt: gmBlacklist.createdAt,
    })
    .from(gmBlacklist)
    .innerJoin(users, eq(users.id, gmBlacklist.userId))
    .where(eq(gmBlacklist.gmUserId, gmUserId))
    .orderBy(desc(gmBlacklist.createdAt), desc(gmBlacklist.userId));
  return rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() }));
}

/**
 * Блокує користувача (ідемпотентно; будь-хто будь-кого, крім себе й видаленого): нові заявки на
 * всі ігри того, хто заблокував, відхиляються, але наявні заявки й членства лишаються — це окремі
 * дії (рішення власника). Заблокованого не сповіщають.
 */
export async function addToBlacklist(
  deps: AppDeps,
  gmUserId: number,
  publicId: string,
): Promise<BlacklistEntryDto> {
  const target = await userByPublicId(deps, publicId);
  if (target.id === gmUserId) throw new AppError(400, 'VALIDATION');
  const added = await deps.db.transaction(async (tx) => {
    await assertLiveUser(tx, gmUserId);
    // Видалення, що летіло поруч: заблокувати можна лише живого.
    const u = await lockUser(tx, target.id);
    if (!u || u.status === 'deleted') throw new AppError(404, 'NOT_FOUND');
    return insertBlock(tx, gmUserId, target.id);
  });
  if (added) {
    await logEvent(deps.db, {
      type: 'gm.blacklisted',
      userId: gmUserId,
      entityType: 'user',
      entityId: target.id,
    });
  }
  const [row] = await deps.db
    .select({ createdAt: gmBlacklist.createdAt })
    .from(gmBlacklist)
    .where(and(eq(gmBlacklist.gmUserId, gmUserId), eq(gmBlacklist.userId, target.id)));
  return {
    publicId: target.publicId,
    nickname: target.nickname,
    avatarUrl: target.avatarUrl,
    createdAt: (row?.createdAt ?? new Date()).toISOString(),
  };
}

export async function removeFromBlacklist(
  deps: AppDeps,
  gmUserId: number,
  publicId: string,
): Promise<void> {
  const [u] = await deps.db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.publicId, publicId));
  if (!u) throw new AppError(404, 'NOT_FOUND');
  const [res] = await deps.db
    .delete(gmBlacklist)
    .where(and(eq(gmBlacklist.gmUserId, gmUserId), eq(gmBlacklist.userId, u.id)));
  if (res.affectedRows === 0) throw new AppError(404, 'NOT_FOUND');
  await logEvent(deps.db, {
    type: 'gm.unblacklisted',
    userId: gmUserId,
    entityType: 'user',
    entityId: u.id,
  });
}
