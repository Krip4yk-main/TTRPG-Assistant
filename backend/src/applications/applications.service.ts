import { randomBytes } from 'node:crypto';
import {
  type SQL,
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  or,
} from 'drizzle-orm';
import {
  APPLICATION_QUICK_WITHDRAW_MS,
  APPLICATION_REJECT_COOLDOWN_MS,
  APPLICATION_WITHDRAW_COOLDOWN_MS,
  FINISHED_APPLICATION_STATUSES,
  MY_APPLICATIONS_PAGE,
  applicationBanInputSchema,
  applicationInputSchema,
  type ApplicationCooldownDetails,
  constraintResponseInputSchema,
  meetsAgeRating,
  oneshotPhase,
  type ApplicationDto,
  type ApplicationMembership,
  type ConstraintResponse,
  type GameApplicationDto,
  type GameApplicationsOverviewDto,
  type GameApplicationsPageDto,
  type FinishedApplicationStatus,
  type MyApplicationDto,
  type MyApplicationsOverviewDto,
  type MyApplicationsPageDto,
  applicationsHistoryQuerySchema,
  type QuestionsChangedDetails,
} from '@nri/shared';
import type { AppDeps } from '../app.js';
import { isDuplicateKey, retryDeadlock } from '../db/errors.js';
import {
  applicationConstraintResponses,
  events,
  gameApplications,
  gameBans,
  gameContentWarnings,
  gameMembers,
  gameSessions,
  games,
  gmBlacklist,
  notifications,
  users,
} from '../db/schema/index.js';
import { logEvent } from '../events/events.service.js';
import {
  createOptionalNotification,
  emitNotificationsNew,
  type NotificationRow,
} from '../notifications/notifications.service.js';
import { loadGames, toCardDto, viewerById } from '../games/games.service.js';
import { isHiddenFromNonGm, toCardView, viewerAge } from '../games/games.visibility.js';
import { acceptInvite } from '../player-requests/invites.service.js';
import {
  markReplacementApplied,
  pendingReplacementFor,
} from '../replacements/replacements.rules.js';
import { AppError } from '../http/errors.js';
import { insertBlock, lockUser, type Tx } from './applications.rules.js';
import {
  activeSanctionEnds,
  isPaid,
  sanctionActiveError,
} from '../moderation/sanctions.enforce.js';
import { applicationsChanged, memberJoined } from '../realtime/game-rooms.js';
import { syncChannelPost } from '../telegram-channel/channel.service.js';
import { assertLiveUser } from '../users/live-account.js';
import { markOwnChange, seenFor } from '../views/views.service.js';

type ApplicationRow = typeof gameApplications.$inferSelect;
type GameRow = typeof games.$inferSelect;

/** 8 символів base64url із 6 випадкових байтів. */
const constraintId = (): string => randomBytes(6).toString('base64url');

const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);

// ---------- DTO ----------

type Answer = { response: ConstraintResponse; comment: string | null };

async function responsesOf(
  deps: AppDeps,
  ids: number[],
): Promise<Map<number, Map<string, Answer>>> {
  const out = new Map<number, Map<string, Answer>>();
  if (ids.length === 0) return out;
  const rows = await deps.db
    .select()
    .from(applicationConstraintResponses)
    .where(inArray(applicationConstraintResponses.applicationId, ids));
  for (const r of rows) {
    let m = out.get(r.applicationId);
    if (!m) out.set(r.applicationId, (m = new Map()));
    m.set(r.constraintId, { response: r.response, comment: r.comment });
  }
  return out;
}

/**
 * Членства, що з'явились із цих заявок (за id заявки). Бан адміністрацією й видалення акаунта —
 * просто «вийшов»: причина іншим не розкривається (як у сповіщеннях).
 */
async function membershipsOf(
  deps: AppDeps,
  rows: Pick<ApplicationRow, 'id' | 'gameId' | 'status'>[],
): Promise<Map<number, ApplicationMembership>> {
  const out = new Map<number, ApplicationMembership>();
  const approved = rows.filter((r) => r.status === 'approved');
  if (approved.length === 0) return out;
  const members = await deps.db
    .select({
      applicationId: gameMembers.applicationId,
      leftAt: gameMembers.leftAt,
      leftReason: gameMembers.leftReason,
    })
    .from(gameMembers)
    .where(
      and(
        // `game_id` — для індексу: за `application_id` його немає.
        inArray(gameMembers.gameId, [...new Set(approved.map((r) => r.gameId))]),
        inArray(
          gameMembers.applicationId,
          approved.map((r) => r.id),
        ),
      ),
    );
  for (const m of members) {
    const ended = m.leftReason === 'kicked' || m.leftReason === 'banned' ? m.leftReason : 'left';
    out.set(m.applicationId!, m.leftAt === null ? 'active' : ended);
  }
  return out;
}

function toDto(
  row: ApplicationRow,
  responses: Map<string, Answer> | undefined,
  membership: ApplicationMembership | undefined,
): ApplicationDto {
  return {
    id: row.id,
    gameId: row.gameId,
    status: row.status,
    message: row.message,
    answers: row.answers,
    questions: row.questions,
    constraints: row.constraints.map((c) => {
      const r = responses?.get(c.id);
      return {
        id: c.id,
        text: c.text,
        response: r?.response ?? null,
        comment: r?.comment ?? null,
      };
    }),
    cancelReason: row.cancelReason,
    createdAt: row.createdAt.toISOString(),
    decidedAt: iso(row.decidedAt),
    membership: membership ?? null,
  };
}

async function dtoById(deps: AppDeps, id: number): Promise<ApplicationDto> {
  const [row] = await deps.db.select().from(gameApplications).where(eq(gameApplications.id, id));
  if (!row) throw new AppError(404, 'NOT_FOUND');
  const [responses, memberships] = await Promise.all([
    responsesOf(deps, [id]),
    membershipsOf(deps, [row]),
  ]);
  return toDto(row, responses.get(id), memberships.get(id));
}

// ---------- перевірки ----------

/** Заявки приймаються в `recruiting` і в `started` з `showWhenFull`. */
const acceptsApplications = (g: GameRow): boolean =>
  g.status === 'recruiting' || (g.status === 'started' && g.showWhenFull);

/**
 * Гра під спільним блокуванням: підняття вікової позначки й скасування гри (X-блокування)
 * чекають на заявку/затвердження й навпаки. Неопублікована гра — 404.
 */
async function lockGame(tx: Tx, gameId: number): Promise<GameRow> {
  const [g] = await tx.select().from(games).where(eq(games.id, gameId)).for('share');
  if (!g || isHiddenFromNonGm(g)) throw new AppError(404, 'NOT_FOUND');
  return g;
}

async function hasDoneSession(tx: Tx, gameId: number): Promise<boolean> {
  const [s] = await tx
    .select({ id: gameSessions.id })
    .from(gameSessions)
    .where(and(eq(gameSessions.gameId, gameId), eq(gameSessions.status, 'done')))
    .limit(1);
  return Boolean(s);
}

export async function isBannedInGame(tx: Tx, gameId: number, userId: number): Promise<boolean> {
  const [ban] = await tx
    .select({ id: gameBans.userId })
    .from(gameBans)
    .where(and(eq(gameBans.gameId, gameId), eq(gameBans.userId, userId)));
  return Boolean(ban);
}

export async function isActiveMember(tx: Tx, gameId: number, userId: number): Promise<boolean> {
  const [m] = await tx
    .select({ id: gameMembers.id })
    .from(gameMembers)
    .where(
      and(
        eq(gameMembers.gameId, gameId),
        eq(gameMembers.userId, userId),
        isNull(gameMembers.leftAt),
      ),
    );
  return Boolean(m);
}

export async function hasWarnings(tx: Tx, g: GameRow): Promise<boolean> {
  if (g.customWarnings.length) return true;
  const [w] = await tx
    .select({ id: gameContentWarnings.warningId })
    .from(gameContentWarnings)
    .where(eq(gameContentWarnings.gameId, g.id))
    .limit(1);
  return Boolean(w);
}

/** Заявка, якою керує майстер її гри: чужа → 403, неіснуюча → 404. */
async function loadForGm(deps: AppDeps, gmUserId: number, id: number): Promise<ApplicationRow> {
  const [row] = await deps.db
    .select({ app: gameApplications, gmUserId: games.gmUserId })
    .from(gameApplications)
    .innerJoin(games, eq(games.id, gameApplications.gameId))
    .where(eq(gameApplications.id, id));
  if (!row) throw new AppError(404, 'NOT_FOUND');
  if (row.gmUserId !== gmUserId) throw new AppError(403, 'FORBIDDEN');
  return row.app;
}

// ---------- операції ----------

/**
 * Після коміту зміни заявки: для автора дії вона переглянута (власна зміна — не
 * «оновлення»); пінг `applications` — лише майстру гри й автору заявки.
 */
async function afterChange(
  deps: AppDeps,
  actorId: number,
  applicationId: number,
  gameId: number,
  otherUserId?: number,
): Promise<void> {
  await markOwnChange(deps, actorId, 'application', [applicationId]);
  const gmUserId =
    otherUserId === undefined
      ? (
          await deps.db.select({ gmUserId: games.gmUserId }).from(games).where(eq(games.id, gameId))
        )[0]?.gmUserId
      : undefined;
  applicationsChanged(
    deps,
    gameId,
    [actorId, otherUserId ?? gmUserId].filter((u): u is number => u !== undefined),
  );
}

/**
 * Санкції проти нової заявки (наявні заявки й участь не чіпаються): `application_limit` — уже є
 * хоч одна заявка в статусі `pending` (членства не рахуються); `no_paid_apply` — гра платна.
 */
export async function assertApplySanctions(
  tx: Tx,
  userId: number,
  g: GameRow,
  now: Date,
): Promise<void> {
  const ends = await activeSanctionEnds(tx, userId, now);
  if (ends.has('application_limit')) {
    const [p] = await tx
      .select({ n: count() })
      .from(gameApplications)
      .where(and(eq(gameApplications.userId, userId), eq(gameApplications.status, 'pending')));
    if ((p?.n ?? 0) >= 1) {
      throw sanctionActiveError('application_limit', ends.get('application_limit')!);
    }
  }
  if (ends.has('no_paid_apply') && isPaid(g.priceUah)) {
    throw sanctionActiveError('no_paid_apply', ends.get('no_paid_apply')!);
  }
}

/**
 * Кулдаун повторної заявки на ту саму гру: після власного відкликання — 10 хв, після
 * відхилення майстром — 1 год (від `decided_at`). Прострочені й скасовані системою заявки
 * кулдауну не дають; інші ігри — теж. Інакше 409 `APPLICATION_COOLDOWN` з `retryAt`.
 */
async function assertNoCooldown(tx: Tx, userId: number, gameId: number, now: Date): Promise<void> {
  const since = new Date(now.getTime() - APPLICATION_REJECT_COOLDOWN_MS);
  const rows = await tx
    .select({ status: gameApplications.status, decidedAt: gameApplications.decidedAt })
    .from(gameApplications)
    .where(
      and(
        eq(gameApplications.gameId, gameId),
        eq(gameApplications.userId, userId),
        inArray(gameApplications.status, ['withdrawn', 'rejected']),
        isNotNull(gameApplications.decidedAt),
        gt(gameApplications.decidedAt, since),
      ),
    );
  let retryAt = 0;
  for (const r of rows) {
    const wait =
      r.status === 'rejected' ? APPLICATION_REJECT_COOLDOWN_MS : APPLICATION_WITHDRAW_COOLDOWN_MS;
    retryAt = Math.max(retryAt, r.decidedAt!.getTime() + wait);
  }
  if (retryAt > now.getTime()) {
    const details: ApplicationCooldownDetails = { retryAt: new Date(retryAt).toISOString() };
    throw new AppError(409, 'APPLICATION_COOLDOWN', details);
  }
}

export async function createApplication(
  deps: AppDeps,
  userId: number,
  gameId: number,
  body: unknown,
): Promise<ApplicationDto> {
  const { db } = deps;
  const input = applicationInputSchema.parse(body);
  const now = new Date();
  let id: number;
  try {
    id = await db.transaction(async (tx) => {
      // Порядок блокувань: гра → користувач → заявки (див. `lockUser`). Користувач — X: заявки
      // однієї людини на різні ігри серіалізуються (ліміт `application_limit` рахує `pending`).
      const g = await lockGame(tx, gameId);
      const u = await lockUser(tx, userId, 'update');
      if (!u || u.status === 'deleted') throw new AppError(404, 'NOT_FOUND');
      if (u.isBanned) throw new AppError(403, 'ACCOUNT_BANNED');
      const isGm = g.gmUserId === userId;
      // Вік — до перевірки набору: неповнолітній не дізнається, чи гра ще набирає.
      const viewer = { userId, birthDate: u.birthDate, timezone: u.timezone };
      if (!isGm && !meetsAgeRating(viewerAge(viewer, now), g.ageRating)) {
        throw new AppError(403, 'AGE_RESTRICTED_APPLY');
      }
      // Кампейн на паузі: окремий код, щоб інтерфейс пояснив причину.
      if (g.status === 'paused') throw new AppError(409, 'GAME_PAUSED');
      // Запрошення «на заміну» (План 74) відчиняє набір, закритий через те, що гра вже триває.
      const replacementInvite = isGm ? null : await pendingReplacementFor(tx, gameId, userId, now);
      const replacementOpen =
        replacementInvite !== null && (g.status === 'recruiting' || g.status === 'started');
      if (!acceptsApplications(g) && !replacementOpen) {
        throw new AppError(409, 'APPLICATION_CLOSED');
      }
      const phase = oneshotPhase(g, now);
      if (phase === 'started') throw new AppError(409, 'GAME_ALREADY_STARTED');
      if (phase === 'ended') throw new AppError(409, 'GAME_ALREADY_HELD');
      if (isGm) throw new AppError(403, 'FORBIDDEN');
      if (await isBannedInGame(tx, gameId, userId)) throw new AppError(403, 'BANNED_FROM_GAME');
      const [black] = await tx
        .select({ id: gmBlacklist.userId })
        .from(gmBlacklist)
        .where(and(eq(gmBlacklist.gmUserId, g.gmUserId), eq(gmBlacklist.userId, userId)));
      if (black) throw new AppError(403, 'GM_BLACKLISTED');
      if (await isActiveMember(tx, gameId, userId)) throw new AppError(409, 'APPLICATION_EXISTS');
      await assertNoCooldown(tx, userId, gameId, now);
      await assertApplySanctions(tx, userId, g, now);
      if (input.warningsAccepted !== true && (await hasWarnings(tx, g))) {
        throw new AppError(400, 'WARNINGS_NOT_ACCEPTED');
      }
      const questions = g.applicationQuestions;
      // Питання змінилися між відкриттям форми й поданням: відповіді не можна прив'язати до чужих
      // питань. Нове чинне — у `details`, щоб форма перезавантажилась без зайвого запиту.
      if (
        input.questions !== undefined &&
        (input.questions.length !== questions.length ||
          input.questions.some((q, i) => q !== questions[i]))
      ) {
        const details: QuestionsChangedDetails = { questions };
        throw new AppError(409, 'QUESTIONS_CHANGED', details);
      }
      if (input.answers.length !== questions.length || input.answers.some((a) => a === '')) {
        throw new AppError(400, 'ANSWERS_REQUIRED');
      }
      const invited = await acceptInvite(tx, gameId, userId, now);
      // Дубль активної заявки ловить унікальний `active_key` (ER_DUP_ENTRY → 409 нижче).
      const [res] = await tx
        .insert(gameApplications)
        .values({
          gameId,
          userId,
          message: input.message,
          answers: input.answers,
          questions,
          constraints: input.constraints.map((text) => ({ id: constraintId(), text })),
          warningsAcceptedAt: now,
          invited,
          replacement: replacementInvite !== null,
        })
        .$returningId();
      if (replacementInvite !== null) await markReplacementApplied(tx, replacementInvite, now);
      return res!.id;
    });
  } catch (err) {
    if (isDuplicateKey(err)) throw new AppError(409, 'APPLICATION_EXISTS');
    throw err;
  }
  await logEvent(db, {
    type: 'application.created',
    userId,
    entityType: 'application',
    entityId: id,
    payload: { gameId },
  });
  await afterChange(deps, userId, id, gameId);
  return dtoById(deps, id);
}

/**
 * Відкликання своєї `pending`-заявки. Чужа чи неіснуюча — 404.
 *
 * Швидке відкликання (заявка подана < `APPLICATION_QUICK_WITHDRAW_MS` тому) майстра не турбує:
 * подія `application.withdrawn` іде з `quick: true` (диспетчер її не розсилає), ще не розіслана
 * подія `application.created` позначається обробленою (без сповіщень), а вже створене
 * непрочитане «нова заявка» видаляється — разом із рядком `telegram_outbox` (каскад FK). Прочитане
 * лишається: майстер його вже бачив. Видалення, а не «прочитано»: сповіщення про заявку, якої
 * вже немає, — шум, а історія лишається в подіях. Після коміту — пінг `notification.new`
 * майстру: його вкладки перечитують лічильник.
 */
export async function withdrawApplication(
  deps: AppDeps,
  userId: number,
  id: number,
): Promise<ApplicationDto> {
  const { db } = deps;
  const [row] = await db
    .select({ app: gameApplications, gmUserId: games.gmUserId })
    .from(gameApplications)
    .innerJoin(games, eq(games.id, gameApplications.gameId))
    .where(and(eq(gameApplications.id, id), eq(gameApplications.userId, userId)));
  if (!row) throw new AppError(404, 'NOT_FOUND');
  const now = new Date();
  const quick = now.getTime() - row.app.createdAt.getTime() < APPLICATION_QUICK_WITHDRAW_MS;
  // READ COMMITTED (як у диспетчера): без gap-блокувань, блокувальні читання бачать закомічене.
  const removed = await db.transaction(
    async (tx) => {
      const [res] = await tx
        .update(gameApplications)
        .set({ status: 'withdrawn', decidedAt: now })
        .where(and(eq(gameApplications.id, id), eq(gameApplications.status, 'pending')));
      if (res.affectedRows === 0) throw new AppError(409, 'APPLICATION_CLOSED');
      if (!quick) return [];
      // Спершу подія — за PK, без сканування діапазону черги (вставки `logEvent` не чекають).
      // Диспетчер саме її обробляє (FOR UPDATE SKIP LOCKED) → UPDATE чекає на його коміт і
      // не змінює рядок (`dispatched_at` уже є), а створене ним сповіщення видаляється нижче.
      // Ще не взяв → рядок заблоковано нами, диспетчер його пропустить, а після коміту він уже
      // оброблений. Уже обробив → події тут немає, сповіщення видаляється нижче.
      const pendingEvents = await tx
        .select({ id: events.id })
        .from(events)
        .where(
          and(
            eq(events.type, 'application.created'),
            eq(events.entityType, 'application'),
            eq(events.entityId, id),
            isNull(events.dispatchedAt),
          ),
        );
      for (const ev of pendingEvents) {
        await tx
          .update(events)
          .set({ dispatchedAt: now })
          .where(and(eq(events.id, ev.id), isNull(events.dispatchedAt)));
      }
      const unread = and(
        eq(notifications.userId, row.gmUserId),
        eq(notifications.type, 'application.created'),
        eq(notifications.entityType, 'application'),
        eq(notifications.entityId, id),
        isNull(notifications.readAt),
      );
      const found = await tx
        .select({ id: notifications.id, userId: notifications.userId })
        .from(notifications)
        .where(unread)
        .for('update');
      if (found.length) {
        await tx.delete(notifications).where(
          inArray(
            notifications.id,
            found.map((n) => n.id),
          ),
        );
      }
      return found;
    },
    { isolationLevel: 'read committed' },
  );
  await logEvent(db, {
    type: 'application.withdrawn',
    userId,
    entityType: 'application',
    entityId: id,
    payload: { gameId: row.app.gameId, ...(quick ? { quick: true } : {}) },
  });
  emitNotificationsNew(deps, removed);
  await afterChange(deps, userId, id, row.app.gameId, row.gmUserId);
  return dtoById(deps, id);
}

/**
 * Затвердження: транзакція з блокуваннями «гра (FOR SHARE) → заявник (FOR SHARE) → заявка
 * (FOR UPDATE)» — той самий порядок, що в підняття позначки, бан у грі (гра X) і видалення
 * акаунта (ігри → користувач), тож без взаємоблокувань. Бан у грі перевіряється під
 * блокуванням гри. Межу `maxPlayers` не перевіряємо (рішення власника); вік — так.
 */
export async function approveApplication(
  deps: AppDeps,
  gmUserId: number,
  id: number,
): Promise<ApplicationDto> {
  const { db } = deps;
  const app = await loadForGm(deps, gmUserId, id);
  const now = new Date();
  let briefing: NotificationRow | null = null;
  try {
    await db.transaction(async (tx) => {
      const g = await lockGame(tx, app.gameId);
      const u = await lockUser(tx, app.userId);
      const [locked] = await tx
        .select()
        .from(gameApplications)
        .where(eq(gameApplications.id, id))
        .for('update');
      if (!locked || locked.status !== 'pending') throw new AppError(409, 'APPLICATION_CLOSED');
      if (!u || u.status === 'deleted' || u.isBanned) {
        throw new AppError(409, 'APPLICATION_CLOSED');
      }
      // Пауза: `pending`-заявки лишаються, майстер вирішує після відновлення (відхилити — можна).
      if (g.status === 'paused') throw new AppError(409, 'GAME_PAUSED');
      if (g.status !== 'recruiting' && g.status !== 'started') {
        throw new AppError(409, 'APPLICATION_CLOSED');
      }
      // Прийняти можна до кінця ваншота (запізнілий гравець), далі — лише відхилити.
      if (oneshotPhase(g, now) === 'ended') throw new AppError(409, 'GAME_ALREADY_HELD');
      if (await isBannedInGame(tx, g.id, app.userId)) {
        throw new AppError(403, 'BANNED_FROM_GAME');
      }
      const applicant = { userId: app.userId, birthDate: u.birthDate, timezone: u.timezone };
      if (!meetsAgeRating(viewerAge(applicant, now), g.ageRating)) {
        throw new AppError(403, 'AGE_RESTRICTED_APPLY');
      }
      // Новий гравець посеред модуля чи кампанії (вже була проведена сесія) — майстру підказка
      // «Розкажіть, що було раніше» (План 69).
      const briefingDue = g.kind !== 'oneshot' && (await hasDoneSession(tx, g.id));
      // Активне членство вже є → ER_DUP_ENTRY на `game_members_active_uq` → 409 нижче.
      await tx.insert(gameMembers).values({
        gameId: app.gameId,
        userId: app.userId,
        applicationId: id,
        joinedAt: now,
        briefingDue,
      });
      if (briefingDue) {
        briefing = await createOptionalNotification(deps, tx, {
          userId: gmUserId,
          type: 'game.new_member_briefing',
          category: 'members',
          params: {
            gameId: g.id,
            gameTitle: g.title,
            actor: { publicId: u.publicId, nickname: u.nickname },
          },
          entityType: 'game',
          entityId: g.id,
        });
      }
      await tx
        .update(gameApplications)
        .set({ status: 'approved', decidedAt: now, decidedBy: gmUserId })
        .where(eq(gameApplications.id, id));
    });
  } catch (err) {
    if (isDuplicateKey(err)) throw new AppError(409, 'APPLICATION_EXISTS');
    throw err;
  }
  await logEvent(db, {
    type: 'application.approved',
    userId: gmUserId,
    entityType: 'application',
    entityId: id,
    payload: { gameId: app.gameId, applicantId: app.userId },
  });
  if (briefing) emitNotificationsNew(deps, [briefing]);
  await afterChange(deps, gmUserId, id, app.gameId, app.userId);
  memberJoined(deps, app.gameId, app.userId);
  await syncChannelPost(deps, app.gameId);
  return dtoById(deps, id);
}

export async function rejectApplication(
  deps: AppDeps,
  gmUserId: number,
  id: number,
): Promise<ApplicationDto> {
  const { db } = deps;
  const app = await loadForGm(deps, gmUserId, id);
  const [res] = await db
    .update(gameApplications)
    .set({ status: 'rejected', decidedAt: new Date(), decidedBy: gmUserId })
    .where(and(eq(gameApplications.id, id), eq(gameApplications.status, 'pending')));
  if (res.affectedRows === 0) throw new AppError(409, 'APPLICATION_CLOSED');
  await logEvent(db, {
    type: 'application.rejected',
    userId: gmUserId,
    entityType: 'application',
    entityId: id,
    payload: { gameId: app.gameId, applicantId: app.userId },
  });
  await afterChange(deps, gmUserId, id, app.gameId, app.userId);
  return dtoById(deps, id);
}

/**
 * «Заблокувати» заявника: у цій грі (`game` → `game_bans`) чи в усіх іграх майстра (`all` → список
 * блокувань; решта його `pending`-заявок на ігри майстра теж відхиляються). Для заявника це
 * звичайне відхилення. Наявного членства в інших іграх майстра не чіпає (як чорний список).
 *
 * Порядок блокувань — як у затвердженні: ігри (FOR SHARE) → користувачі (FOR SHARE) → заявки
 * (FOR UPDATE). Подання бере рядок заявника X, тож або вже закомічене (заявку відхилено тут), або
 * бачить бан. Гра, заявку на яку подано вже після читання кандидатів, не блокується: для
 * відхилення це не потрібно.
 *
 * Повтор після успіху повертає поточний стан (для `all` ще й відхиляє решту `pending`); закрита
 * інакше заявка — 409 `APPLICATION_CLOSED` без блокування.
 */
export async function banApplicant(
  deps: AppDeps,
  gmUserId: number,
  id: number,
  body: unknown,
): Promise<ApplicationDto> {
  const { db } = deps;
  const { scope } = applicationBanInputSchema.parse(body);
  const app = await loadForGm(deps, gmUserId, id);
  const { userId } = app;
  // Ця заявка й (для `all`) решта `pending` цієї людини на ігри цього майстра.
  const targets = (q: Tx | AppDeps['db']) =>
    q
      .select({ id: gameApplications.id, gameId: gameApplications.gameId })
      .from(gameApplications)
      .innerJoin(games, eq(games.id, gameApplications.gameId))
      .where(
        or(
          eq(gameApplications.id, id),
          scope === 'all'
            ? and(
                eq(gameApplications.userId, userId),
                eq(gameApplications.status, 'pending'),
                eq(games.gmUserId, gmUserId),
              )
            : undefined,
        ),
      );
  const now = new Date();
  const { rejected, blocked } = await retryDeadlock(async () => {
    // До транзакції: неблокувальне читання в ній зафіксувало б знімок ще до блокувань.
    const known = await targets(db);
    return db.transaction(async (tx) => {
      await tx
        .select({ id: games.id })
        .from(games)
        .where(inArray(games.id, [...new Set(known.map((t) => t.gameId))]))
        .orderBy(asc(games.id))
        .for('share');
      await assertLiveUser(tx, gmUserId);
      const u = await lockUser(tx, userId);
      const ids = (await targets(tx)).map((t) => t.id);
      const apps = await tx
        .select()
        .from(gameApplications)
        .where(inArray(gameApplications.id, ids))
        .orderBy(asc(gameApplications.id))
        .for('update');
      const locked = apps.find((a) => a.id === id);
      let already = false;
      if (locked?.status === 'rejected') {
        const [done] =
          scope === 'game'
            ? await tx
                .select({ id: gameBans.userId })
                .from(gameBans)
                .where(and(eq(gameBans.gameId, app.gameId), eq(gameBans.userId, userId)))
                .for('share')
            : await tx
                .select({ id: gmBlacklist.userId })
                .from(gmBlacklist)
                .where(and(eq(gmBlacklist.gmUserId, gmUserId), eq(gmBlacklist.userId, userId)))
                .for('share');
        already = Boolean(done);
      }
      if (!already && (locked?.status !== 'pending' || !u || u.status === 'deleted')) {
        throw new AppError(409, 'APPLICATION_CLOSED');
      }
      let blocked = false;
      if (!already && scope === 'all') blocked = await insertBlock(tx, gmUserId, userId);
      else if (!already) {
        const [ins] = await tx.insert(gameBans).ignore().values({ gameId: app.gameId, userId });
        blocked = ins.affectedRows > 0;
      }
      // Уже заблокований (`all`): решта `pending`, подана до блокування з профілю, теж відхиляється.
      const pending = apps.filter((a) => a.status === 'pending');
      if (pending.length === 0) return { rejected: [], blocked };
      await tx
        .update(gameApplications)
        .set({ status: 'rejected', decidedAt: now, decidedBy: gmUserId })
        .where(
          inArray(
            gameApplications.id,
            pending.map((a) => a.id),
          ),
        );
      return { rejected: pending, blocked };
    });
  });
  for (const a of rejected) {
    await logEvent(db, {
      type: 'application.rejected',
      userId: gmUserId,
      entityType: 'application',
      entityId: a.id,
      payload: { gameId: a.gameId, applicantId: userId },
    });
  }
  if (blocked) {
    // Журнал: жодна з цих подій нікого не сповіщає (не був учасником, скасованих заявок немає).
    await logEvent(
      db,
      scope === 'game'
        ? {
            type: 'member.banned',
            userId: gmUserId,
            entityType: 'game',
            entityId: app.gameId,
            payload: {
              gameId: app.gameId,
              memberId: userId,
              wasMember: false,
              cancelledApplicationIds: [],
            },
          }
        : { type: 'gm.blacklisted', userId: gmUserId, entityType: 'user', entityId: userId },
    );
  }
  for (const a of rejected) await afterChange(deps, gmUserId, a.id, a.gameId, userId);
  return dtoById(deps, id);
}

/** Відповідь майстра на обмеження — до й після затвердження (`pending`/`approved`). */
export async function respondToConstraint(
  deps: AppDeps,
  gmUserId: number,
  id: number,
  constraintIdParam: string,
  body: unknown,
): Promise<ApplicationDto> {
  const input = constraintResponseInputSchema.parse(body);
  const app = await loadForGm(deps, gmUserId, id);
  const values = { response: input.response, comment: input.comment };
  const write = async (tx: Tx): Promise<void> => {
    // Під блокуванням: стирання акаунта автора прибирає межі разом із відповідями на них.
    const [locked] = await tx
      .select({ status: gameApplications.status, constraints: gameApplications.constraints })
      .from(gameApplications)
      .where(eq(gameApplications.id, id))
      .for('update');
    if (!locked?.constraints.some((c) => c.id === constraintIdParam)) {
      throw new AppError(404, 'NOT_FOUND');
    }
    if (locked.status !== 'pending' && locked.status !== 'approved') {
      throw new AppError(409, 'APPLICATION_CLOSED');
    }
    await tx
      .insert(applicationConstraintResponses)
      .values({ applicationId: id, constraintId: constraintIdParam, ...values })
      .onDuplicateKeyUpdate({ set: values });
    // Відповідь майстра — зміна заявки для автора (стан «оновлено»).
    await tx
      .update(gameApplications)
      .set({ updatedAt: new Date() })
      .where(eq(gameApplications.id, id));
  };
  await retryDeadlock(() => deps.db.transaction(write));
  await afterChange(deps, gmUserId, id, app.gameId, app.userId);
  return dtoById(deps, id);
}

/** «Мої заявки»: з карткою гри (вікові правила — `toCardView`). */
export async function listMyApplications(
  deps: AppDeps,
  userId: number,
): Promise<MyApplicationDto[]> {
  const rows = await deps.db
    .select()
    .from(gameApplications)
    .where(eq(gameApplications.userId, userId))
    .orderBy(desc(gameApplications.createdAt), desc(gameApplications.id));
  return myApplicationDtos(deps, userId, rows);
}

/** Сторінка завершених заявок одного статусу, новіші першими (на один більше — чи є далі). */
async function finishedPage(
  deps: AppDeps,
  userId: number,
  status: FinishedApplicationStatus,
  before: number | undefined,
): Promise<{ rows: ApplicationRow[]; next: number | null }> {
  const rows = await deps.db
    .select()
    .from(gameApplications)
    .where(
      and(
        eq(gameApplications.userId, userId),
        eq(gameApplications.status, status),
        before === undefined ? undefined : lt(gameApplications.id, before),
      ),
    )
    .orderBy(desc(gameApplications.id))
    .limit(MY_APPLICATIONS_PAGE + 1);
  const more = rows.length > MY_APPLICATIONS_PAGE;
  if (more) rows.pop();
  return { rows, next: more ? rows.at(-1)!.id : null };
}

/**
 * «Мої заявки» (План 77): живі (`pending`, `approved`) — усі, бо важливі; завершені — перша
 * сторінка кожного статусу й курсор до решти (`history`).
 */
export async function myApplicationsOverview(
  deps: AppDeps,
  userId: number,
): Promise<MyApplicationsOverviewDto> {
  const [counts, live, ...pages] = await Promise.all([
    deps.db
      .select({ status: gameApplications.status, n: count() })
      .from(gameApplications)
      .where(
        and(
          eq(gameApplications.userId, userId),
          inArray(gameApplications.status, [...FINISHED_APPLICATION_STATUSES]),
        ),
      )
      .groupBy(gameApplications.status),
    deps.db
      .select()
      .from(gameApplications)
      .where(
        and(
          eq(gameApplications.userId, userId),
          inArray(gameApplications.status, ['pending', 'approved']),
        ),
      ),
    ...FINISHED_APPLICATION_STATUSES.map((s) => finishedPage(deps, userId, s, undefined)),
  ]);
  const totals: MyApplicationsOverviewDto['totals'] = {};
  for (const c of counts) totals[c.status as FinishedApplicationStatus] = c.n;
  const more: MyApplicationsOverviewDto['more'] = {};
  FINISHED_APPLICATION_STATUSES.forEach((s, i) => {
    const next = pages[i]!.next;
    if (next !== null) more[s] = next;
  });
  const rows = [...live, ...pages.flatMap((p) => p.rows)].sort(
    (a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id - a.id,
  );
  return { items: await myApplicationDtos(deps, userId, rows), more, totals };
}

/** Наступна сторінка завершених заявок статусу `status` — старіші за `before`. */
export async function myApplicationsHistory(
  deps: AppDeps,
  userId: number,
  query: unknown,
): Promise<MyApplicationsPageDto> {
  const { status, before } = applicationsHistoryQuerySchema.parse(query);
  const page = await finishedPage(deps, userId, status, before);
  return { items: await myApplicationDtos(deps, userId, page.rows), nextCursor: page.next };
}

async function myApplicationDtos(
  deps: AppDeps,
  userId: number,
  rows: ApplicationRow[],
): Promise<MyApplicationDto[]> {
  if (rows.length === 0) return [];
  const gameIds = [...new Set(rows.map((r) => r.gameId))];
  const [loaded, responses, memberships, viewer, seen] = await Promise.all([
    loadGames(deps, inArray(games.id, gameIds)),
    responsesOf(
      deps,
      rows.map((r) => r.id),
    ),
    membershipsOf(deps, rows),
    viewerById(deps, userId),
    seenFor(deps, userId, 'application', rows),
  ]);
  const now = new Date();
  const cards = new Map(
    loaded.map((l) => [l.row.id, toCardView(toCardDto(l, now), l.row.gmUserId, viewer, now)]),
  );
  return rows.flatMap((r) => {
    const game = cards.get(r.gameId);
    if (!game) return [];
    const dto = toDto(r, responses.get(r.id), memberships.get(r.id));
    return [{ ...dto, game, seen: seen.get(r.id) ?? ('new' as const) }];
  });
}

/** Заявки на гру — лише майстру; вік заявника не розкривається, лише `meetsAgeRating`. */
export async function listGameApplications(
  deps: AppDeps,
  gmUserId: number,
  gameId: number,
): Promise<GameApplicationDto[]> {
  const g = await gameForGm(deps, gmUserId, gameId);
  const rows = await gameApplicationRows(deps, eq(gameApplications.gameId, gameId));
  return gameApplicationDtos(deps, g, gmUserId, rows);
}

/**
 * Заявки на гру для майстра сторінками (План 77): `pending` і `approved` — усі (рішення й склад),
 * розглянуті — перша сторінка кожного статусу (новіші першими), курсори й повні лічильники.
 */
export async function gameApplicationsOverview(
  deps: AppDeps,
  gmUserId: number,
  gameId: number,
): Promise<GameApplicationsOverviewDto> {
  const g = await gameForGm(deps, gmUserId, gameId);
  const [counts, live, ...pages] = await Promise.all([
    deps.db
      .select({ status: gameApplications.status, n: count() })
      .from(gameApplications)
      .where(
        and(
          eq(gameApplications.gameId, gameId),
          inArray(gameApplications.status, [...FINISHED_APPLICATION_STATUSES]),
        ),
      )
      .groupBy(gameApplications.status),
    gameApplicationRows(
      deps,
      and(
        eq(gameApplications.gameId, gameId),
        inArray(gameApplications.status, ['pending', 'approved']),
      ),
    ),
    ...FINISHED_APPLICATION_STATUSES.map((s) => gameFinishedPage(deps, gameId, s, undefined)),
  ]);
  const totals: GameApplicationsOverviewDto['totals'] = {};
  for (const c of counts) totals[c.status as FinishedApplicationStatus] = c.n;
  const more: GameApplicationsOverviewDto['more'] = {};
  FINISHED_APPLICATION_STATUSES.forEach((s, i) => {
    const next = pages[i]!.next;
    if (next !== null) more[s] = next;
  });
  const rows = [...live, ...pages.flatMap((p) => p.rows)];
  return { items: await gameApplicationDtos(deps, g, gmUserId, rows), more, totals };
}

/** Наступна сторінка розглянутих заявок на гру статусу `status` — старіші за `before`. */
export async function gameApplicationsHistory(
  deps: AppDeps,
  gmUserId: number,
  gameId: number,
  query: unknown,
): Promise<GameApplicationsPageDto> {
  const { status, before } = applicationsHistoryQuerySchema.parse(query);
  const g = await gameForGm(deps, gmUserId, gameId);
  const page = await gameFinishedPage(deps, gameId, status, before);
  return {
    items: await gameApplicationDtos(deps, g, gmUserId, page.rows),
    nextCursor: page.next,
  };
}

/** Гра, якщо глядач — її майстер; інакше 404 (прихована) чи 403. */
async function gameForGm(deps: AppDeps, gmUserId: number, gameId: number) {
  const [g] = await deps.db.select().from(games).where(eq(games.id, gameId));
  if (!g) throw new AppError(404, 'NOT_FOUND');
  if (g.gmUserId !== gmUserId) {
    throw isHiddenFromNonGm(g) ? new AppError(404, 'NOT_FOUND') : new AppError(403, 'FORBIDDEN');
  }
  return g;
}

function gameApplicationRows(deps: AppDeps, where: SQL | undefined, limit?: number) {
  const q = deps.db
    .select({
      app: gameApplications,
      publicId: users.publicId,
      nickname: users.nickname,
      avatarUrl: users.avatarUrl,
      birthDate: users.birthDate,
      timezone: users.timezone,
      status: users.status,
    })
    .from(gameApplications)
    .innerJoin(users, eq(users.id, gameApplications.userId))
    .where(where)
    .orderBy(desc(gameApplications.id));
  return limit === undefined ? q : q.limit(limit);
}

type GameApplicationRow = Awaited<ReturnType<typeof gameApplicationRows>>[number];

async function gameFinishedPage(
  deps: AppDeps,
  gameId: number,
  status: FinishedApplicationStatus,
  before: number | undefined,
): Promise<{ rows: GameApplicationRow[]; next: number | null }> {
  const rows = await gameApplicationRows(
    deps,
    and(
      eq(gameApplications.gameId, gameId),
      eq(gameApplications.status, status),
      before === undefined ? undefined : lt(gameApplications.id, before),
    ),
    MY_APPLICATIONS_PAGE + 1,
  );
  const more = rows.length > MY_APPLICATIONS_PAGE;
  if (more) rows.pop();
  return { rows, next: more ? rows.at(-1)!.app.id : null };
}

async function gameApplicationDtos(
  deps: AppDeps,
  g: typeof games.$inferSelect,
  gmUserId: number,
  rows: GameApplicationRow[],
): Promise<GameApplicationDto[]> {
  // Старші першими (як було): сторінка сама групує й сортує.
  rows = [...rows].sort(
    (a, b) => a.app.createdAt.getTime() - b.app.createdAt.getTime() || a.app.id - b.app.id,
  );
  const [responses, memberships, seen] = await Promise.all([
    responsesOf(
      deps,
      rows.map((r) => r.app.id),
    ),
    membershipsOf(
      deps,
      rows.map((r) => r.app),
    ),
    seenFor(
      deps,
      gmUserId,
      'application',
      rows.map((r) => r.app),
    ),
  ]);
  const now = new Date();
  return rows.map((r) => ({
    seen: seen.get(r.app.id) ?? ('new' as const),
    ...toDto(r.app, responses.get(r.app.id), memberships.get(r.app.id)),
    applicant: { publicId: r.publicId, nickname: r.nickname, avatarUrl: r.avatarUrl },
    ...(r.app.invited ? { invited: true as const } : {}),
    ...(r.app.replacement ? { replacement: true as const } : {}),
    meetsAgeRating: meetsAgeRating(
      viewerAge(
        {
          userId: r.app.userId,
          // Дата народження видаленого лишається в БД, але назовні — як у стертого.
          birthDate: r.status === 'deleted' ? null : r.birthDate,
          timezone: r.timezone,
        },
        now,
      ),
      g.ageRating,
    ),
  }));
}
