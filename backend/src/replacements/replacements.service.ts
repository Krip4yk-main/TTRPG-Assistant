import { and, count, eq, gt, inArray, isNull, ne, or } from 'drizzle-orm';
import {
  ageOn,
  availabilityFit,
  defaultNotificationPrefs,
  localDate,
  meetsAgeRating,
  oneshotPhase,
  REPLACEMENT_BATCH,
  REPLACEMENT_WINDOW_HOURS,
  type BusyInterval,
  type ReplaceAnswer,
  type ReplacementBlock,
  type ReplacementCallResultDto,
  type ReplacementStatusDto,
  type TelegramActionResult,
} from '@nri/shared';
import type { AppDeps } from '../app.js';
import {
  assertApplySanctions,
  createApplication,
  hasWarnings,
} from '../applications/applications.service.js';
import type { Tx } from '../applications/applications.rules.js';
import { getAvailability } from '../availability/availability.service.js';
import { gameBusyIntervalsForUsers } from '../calendar/game-busy.service.js';
import { isDuplicateKey } from '../db/errors.js';
import {
  authIdentities,
  gameApplications,
  gameBans,
  gameMembers,
  games,
  gameSessions,
  gmBlacklist,
  notificationPrefs,
  playerRequests,
  replacementCalls,
  replacementInvites,
  sessionRsvp,
  userProfiles,
  users,
} from '../db/schema/index.js';
import { AppError } from '../http/errors.js';
import { canSchedule } from '../members/co-gm.js';
import {
  createNotification,
  emitNotificationsNew,
  type NotificationRow,
} from '../notifications/notifications.service.js';
import { importedBusyForUsers } from '../scheduling/ical/calendar-import.service.js';

type GameRow = typeof games.$inferSelect;
type SessionRow = typeof gameSessions.$inferSelect;

const HOUR_MS = 3_600_000;
/** Текст заявки, поданої кнопкою «Хочу» в Telegram (майстер бачить його як повідомлення). */
export const REPLACEMENT_MESSAGE = 'Хочу на заміну (відповідь на запрошення в Telegram).';

/** Кінець сесії з урахуванням вікна приблизного початку. */
const sessionEnd = (s: SessionRow): Date =>
  new Date(s.startsAt.getTime() + ((s.startWindowMinutes ?? 0) + s.durationMinutes) * 60_000);

async function loadSession(
  deps: Pick<AppDeps, 'db'>,
  sessionId: number,
): Promise<{ session: SessionRow; game: GameRow }> {
  const [row] = await deps.db
    .select({ session: gameSessions, game: games })
    .from(gameSessions)
    .innerJoin(games, eq(games.id, gameSessions.gameId))
    .where(eq(gameSessions.id, sessionId));
  if (!row) throw new AppError(404, 'NOT_FOUND');
  return row;
}

/**
 * Чи є «дірка»: хтось з учасників відповів «не буду» на цю сесію, або активних учасників менше
 * за максимум гри.
 */
async function hasGap(db: AppDeps['db'] | Tx, game: GameRow, sessionId: number): Promise<boolean> {
  const [[members], [declined]] = await Promise.all([
    db
      .select({ n: count() })
      .from(gameMembers)
      .where(and(eq(gameMembers.gameId, game.id), isNull(gameMembers.leftAt))),
    db
      .select({ n: count() })
      .from(sessionRsvp)
      .innerJoin(
        gameMembers,
        and(
          eq(gameMembers.gameId, game.id),
          eq(gameMembers.userId, sessionRsvp.userId),
          isNull(gameMembers.leftAt),
        ),
      )
      .where(and(eq(sessionRsvp.sessionId, sessionId), eq(sessionRsvp.status, 'not_going'))),
  ]);
  return (declined?.n ?? 0) > 0 || (members?.n ?? 0) < game.maxPlayers;
}

/** Чому кликати не можна (без перевірки «вже кликали»); `null` — можна. */
async function blockOf(
  deps: Pick<AppDeps, 'db'>,
  game: GameRow,
  session: SessionRow,
  now: Date,
): Promise<ReplacementBlock | null> {
  if (game.status !== 'recruiting' && game.status !== 'started') return 'closed';
  const phase = oneshotPhase(game, now);
  if (phase === 'started' || phase === 'ended') return 'closed';
  if (session.status !== 'scheduled' || session.startsAt.getTime() <= now.getTime()) return 'past';
  if (session.startsAt.getTime() - now.getTime() > REPLACEMENT_WINDOW_HOURS * HOUR_MS) {
    return 'not_soon';
  }
  return (await hasGap(deps.db, game, session.id)) ? null : 'no_gap';
}

async function statusOf(
  deps: Pick<AppDeps, 'db'>,
  game: GameRow,
  session: SessionRow,
  now: Date,
): Promise<ReplacementStatusDto> {
  const [call] = await deps.db
    .select({ at: replacementCalls.createdAt, invited: replacementCalls.invited })
    .from(replacementCalls)
    .where(eq(replacementCalls.sessionId, session.id));
  const block: ReplacementBlock | null = call ? 'called' : await blockOf(deps, game, session, now);
  return {
    available: block === null,
    block,
    call: call ? { at: call.at.toISOString(), invited: call.invited } : null,
  };
}

/** `GET /api/sessions/:id/replacement`: стан кнопки для майстра чи співмайстра. */
export async function replacementStatus(
  deps: AppDeps,
  userId: number,
  sessionId: number,
  now = new Date(),
): Promise<ReplacementStatusDto> {
  const { session, game } = await loadSession(deps, sessionId);
  if (!(await canSchedule(deps.db, game, userId))) throw new AppError(403, 'FORBIDDEN');
  return statusOf(deps, game, session, now);
}

/** Кандидат пройшов SQL-відбір; решту перевіряє `fits`. */
interface Candidate {
  id: number;
  birthDate: string | null;
  timezone: string;
  city: string | null;
  formats: string[];
  seeking: boolean;
}

const sameCity = (a: string | null, b: string | null): boolean =>
  !!a && !!b && a.trim().toLocaleLowerCase('uk') === b.trim().toLocaleLowerCase('uk');

/** Перемішати (Фішер — Єйтс). */
function shuffle<T>(items: T[], random: () => number): T[] {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}

/**
 * Хто отримає запрошення: дав згоду (Telegram-категорія `replacements`) і прив'язав Telegram;
 * активний, без бану; не майстер і не учасник; без заявки чи бану в цій грі; без чорного списку
 * з майстром в обидва боки; вік за рейтингом; санкції не забороняють заявку; онлайн — будь-хто,
 * наживо — те саме місто в профілі; бажані формати профілю (якщо є) містять формат гри; уся
 * сесія вільна в календарі (порожнє — «невідомо», таких не кличемо). Спершу ті, хто «Шукає
 * гру», далі решта; усередині — випадково; щонайбільше `REPLACEMENT_BATCH`.
 */
export async function pickCandidates(
  deps: AppDeps,
  game: GameRow,
  session: SessionRow,
  now: Date,
  random: () => number = Math.random,
): Promise<number[]> {
  const { db } = deps;
  const rows = await db
    .select({
      id: users.id,
      birthDate: users.birthDate,
      timezone: users.timezone,
      prefs: notificationPrefs.telegram,
      city: userProfiles.city,
      formats: userProfiles.preferredFormats,
      requestPaused: playerRequests.paused,
      requestEnds: playerRequests.expiresAt,
    })
    .from(users)
    .innerJoin(
      authIdentities,
      and(eq(authIdentities.userId, users.id), eq(authIdentities.provider, 'telegram')),
    )
    .innerJoin(notificationPrefs, eq(notificationPrefs.userId, users.id))
    .leftJoin(userProfiles, eq(userProfiles.userId, users.id))
    .leftJoin(playerRequests, eq(playerRequests.userId, users.id))
    .where(and(eq(users.status, 'active'), eq(users.isBanned, false), ne(users.id, game.gmUserId)));
  const consenting = rows.filter(
    (r) => (r.prefs.replacements ?? defaultNotificationPrefs().telegram.replacements) === true,
  );
  if (consenting.length === 0) return [];
  const ids = consenting.map((r) => r.id);

  // Хто вже в грі, подав заявку, має бан у грі чи чорний список із майстром — не кличемо.
  const [members, apps, bans, blocks] = await Promise.all([
    db
      .select({ id: gameMembers.userId })
      .from(gameMembers)
      .where(
        and(
          eq(gameMembers.gameId, game.id),
          isNull(gameMembers.leftAt),
          inArray(gameMembers.userId, ids),
        ),
      ),
    db
      .select({ id: gameApplications.userId })
      .from(gameApplications)
      .where(
        and(
          eq(gameApplications.gameId, game.id),
          eq(gameApplications.status, 'pending'),
          inArray(gameApplications.userId, ids),
        ),
      ),
    db
      .select({ id: gameBans.userId })
      .from(gameBans)
      .where(and(eq(gameBans.gameId, game.id), inArray(gameBans.userId, ids))),
    db
      .select({ gm: gmBlacklist.gmUserId, user: gmBlacklist.userId })
      .from(gmBlacklist)
      .where(
        or(
          and(eq(gmBlacklist.gmUserId, game.gmUserId), inArray(gmBlacklist.userId, ids)),
          and(eq(gmBlacklist.userId, game.gmUserId), inArray(gmBlacklist.gmUserId, ids)),
        ),
      ),
  ]);
  const out = new Set<number>([
    ...members.map((m) => m.id),
    ...apps.map((a) => a.id),
    ...bans.map((b) => b.id),
    ...blocks.map((b) => (b.gm === game.gmUserId ? b.user : b.gm)),
  ]);

  const candidates: Candidate[] = consenting
    .filter((r) => !out.has(r.id))
    .map((r) => ({
      id: r.id,
      birthDate: r.birthDate,
      timezone: r.timezone,
      city: r.city,
      formats: r.formats ?? [],
      seeking: r.requestPaused === false && !!r.requestEnds && r.requestEnds > now,
    }))
    .filter((c) => {
      const age = c.birthDate ? ageOn(c.birthDate, localDate(now, c.timezone)) : null;
      if (!meetsAgeRating(age, game.ageRating)) return false;
      if (c.formats.length > 0 && !c.formats.includes(game.format)) return false;
      return game.format === 'online' || sameCity(c.city, game.city);
    });
  if (candidates.length === 0) return [];

  // Календар: уся сесія вільна, без власних ігор і імпортованої зайнятості.
  const start = session.startsAt;
  const end = sessionEnd(session);
  const occ = [{ start, end }];
  const cids = candidates.map((c) => c.id);
  const [gameBusy, imported] = await Promise.all([
    gameBusyIntervalsForUsers(deps, cids, start, end, now),
    importedBusyForUsers(db, cids, start, end),
  ]);
  const free: Candidate[] = [];
  for (const c of candidates) {
    const busy: BusyInterval[] = [
      ...(gameBusy.get(c.id) ?? []).filter((b) => b.gameId !== game.id),
      ...(imported.get(c.id) ?? []),
    ];
    const availability = await getAvailability(deps, c.id);
    if (availabilityFit(occ, availability, busy, { includeUnmarked: false }).fit === 'full') {
      free.push(c);
    }
  }

  // Санкції (обмеження заявок) — тими самими правилами, що й подання заявки.
  const allowed: Candidate[] = [];
  for (const c of [
    ...shuffle(
      free.filter((c) => c.seeking),
      random,
    ),
    ...shuffle(
      free.filter((c) => !c.seeking),
      random,
    ),
  ]) {
    if (allowed.length >= REPLACEMENT_BATCH) break;
    try {
      await db.transaction((tx) => assertApplySanctions(tx, c.id, game, now));
      allowed.push(c);
    } catch (err) {
      if (!(err instanceof AppError)) throw err;
    }
  }
  return allowed.map((c) => c.id);
}

/**
 * `POST /api/sessions/:id/replacement`: майстер чи співмайстер кличе на заміну. Нікого не
 * знайшлося — виклик не записується (можна спробувати пізніше); інакше — один раз на сесію.
 */
export async function callReplacement(
  deps: AppDeps,
  userId: number,
  sessionId: number,
  now = new Date(),
  random: () => number = Math.random,
): Promise<ReplacementCallResultDto> {
  const { session, game } = await loadSession(deps, sessionId);
  if (!(await canSchedule(deps.db, game, userId))) throw new AppError(403, 'FORBIDDEN');
  const before = await statusOf(deps, game, session, now);
  if (!before.available) {
    throw new AppError(409, 'REPLACEMENT_UNAVAILABLE', { block: before.block });
  }
  const ids = await pickCandidates(deps, game, session, now, random);
  if (ids.length === 0) {
    return { invited: 0, status: before };
  }
  const [caller] = await deps.db
    .select({ publicId: users.publicId, nickname: users.nickname })
    .from(users)
    .where(eq(users.id, userId));
  let notes: NotificationRow[];
  try {
    notes = await deps.db.transaction(async (tx) => {
      const [res] = await tx
        .insert(replacementCalls)
        .values({
          sessionId,
          gameId: game.id,
          calledBy: userId,
          invited: ids.length,
          createdAt: now,
        })
        .$returningId();
      const created: NotificationRow[] = [];
      for (const uid of ids) {
        const [inv] = await tx
          .insert(replacementInvites)
          .values({ callId: res!.id, userId: uid, createdAt: now })
          .$returningId();
        const note = await createNotification(deps, tx, {
          userId: uid,
          type: 'session.replacement_call',
          category: 'replacements',
          params: {
            gameId: game.id,
            gameTitle: game.title,
            sessionId,
            startsAt: session.startsAt.toISOString(),
            startWindowMinutes: session.startWindowMinutes,
            replacementInviteId: inv!.id,
            ...(caller && { actor: { publicId: caller.publicId, nickname: caller.nickname } }),
          },
          entityType: 'game',
          entityId: game.id,
        });
        if (note) created.push(note);
      }
      return created;
    });
  } catch (err) {
    if (isDuplicateKey(err))
      throw new AppError(409, 'REPLACEMENT_UNAVAILABLE', { block: 'called' });
    throw err;
  }
  if (notes.length) emitNotificationsNew(deps, notes);
  return { invited: ids.length, status: await statusOf(deps, game, session, now) };
}

/** Вимкнути згоду (кнопка «Більше не кликати»): Telegram-категорію `replacements`. */
async function stopCalls(deps: Pick<AppDeps, 'db'>, userId: number): Promise<void> {
  const [row] = await deps.db
    .select({ telegram: notificationPrefs.telegram })
    .from(notificationPrefs)
    .where(eq(notificationPrefs.userId, userId));
  if (!row) return; // Без рядка — значення за замовчуванням, а там і так вимкнено.
  await deps.db
    .update(notificationPrefs)
    .set({ telegram: { ...row.telegram, replacements: false } })
    .where(eq(notificationPrefs.userId, userId));
}

/**
 * Кнопка запрошення в Telegram. Чуже чи неіснуюче запрошення — 404. Повторне натискання після
 * відповіді — поточний стан без змін. «Хочу» — заявка з позначкою «на заміну», коли в грі немає
 * питань і попереджень (інакше — відповісти на сайті); місце вже не потрібне — `replace_taken`.
 */
export async function answerReplacement(
  deps: AppDeps,
  userId: number,
  inviteId: number,
  value: ReplaceAnswer,
  now = new Date(),
): Promise<TelegramActionResult['result']> {
  const [row] = await deps.db
    .select({ invite: replacementInvites, session: gameSessions, game: games })
    .from(replacementInvites)
    .innerJoin(replacementCalls, eq(replacementCalls.id, replacementInvites.callId))
    .innerJoin(gameSessions, eq(gameSessions.id, replacementCalls.sessionId))
    .innerJoin(games, eq(games.id, replacementCalls.gameId))
    .where(eq(replacementInvites.id, inviteId));
  if (!row || row.invite.userId !== userId) throw new AppError(404, 'NOT_FOUND');
  const { invite, session, game } = row;
  const decline = () =>
    deps.db
      .update(replacementInvites)
      .set({ status: 'declined', decidedAt: now })
      .where(and(eq(replacementInvites.id, inviteId), eq(replacementInvites.status, 'pending')));
  if (value === 'stop') {
    await decline();
    await stopCalls(deps, userId);
    return 'replace_stopped';
  }
  if (invite.status === 'applied') return 'replace_applied';
  if (invite.status === 'declined' || value === 'no') {
    await decline();
    return 'replace_declined';
  }
  if ((await blockOf(deps, game, session, now)) !== null) return 'replace_taken';
  const needsSite =
    game.applicationQuestions.length > 0 ||
    (await deps.db.transaction((tx) => hasWarnings(tx, game)));
  if (needsSite) return 'replace_site';
  await createApplication(deps, userId, game.id, {
    warningsAccepted: true,
    answers: [],
    message: REPLACEMENT_MESSAGE,
    constraints: [],
  });
  return 'replace_applied';
}

/** Для тестів і журналу: запрошення цього виклику. */
export async function invitesOfSession(
  deps: Pick<AppDeps, 'db'>,
  sessionId: number,
): Promise<{ userId: number; status: string }[]> {
  return deps.db
    .select({ userId: replacementInvites.userId, status: replacementInvites.status })
    .from(replacementInvites)
    .innerJoin(replacementCalls, eq(replacementCalls.id, replacementInvites.callId))
    .where(and(eq(replacementCalls.sessionId, sessionId), gt(replacementInvites.id, 0)));
}
