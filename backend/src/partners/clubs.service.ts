import { and, asc, eq, inArray, isNotNull, ne, or, sql } from 'drizzle-orm';
import {
  clubInviteSchema,
  gameClubsInputSchema,
  type ClubMembershipDto,
  type ClubPersonDto,
  type GameClubsDto,
  type GameClubsViewDto,
  type LiveClubDto,
  type GameStatus,
  type OwnedClubDto,
} from '@nri/shared';
import type { AppDeps } from '../app.js';
import type { Tx } from '../applications/applications.rules.js';
import type { Db } from '../db/client.js';
import {
  clubGms,
  gameClubs,
  games,
  gmBlacklist,
  partners,
  partnerships,
  users,
  partnerMembers,
} from '../db/schema/index.js';
import { AppError } from '../http/errors.js';
import {
  createNotification,
  emitNotificationsNew,
} from '../notifications/notifications.service.js';
import { liveWhere, todayKyiv } from './partners.service.js';

type DbLike = Db | Tx;

/**
 * Позначка клубу на грі видима, якщо гра вже почалась (триває, пауза, завершена) — тоді вона
 * лишається назавжди; інакше — лише поки співпраця «клуб» жива й майстер гри підтверджений у
 * клубі (План 84, рішення власника 4).
 */
export const STARTED_STATUSES: readonly GameStatus[] = ['started', 'paused', 'finished'];
/** Відхилене запрошення можна повторити не раніше ніж за стільки днів. */
export const CLUB_REINVITE_DAYS = 30;
/** Прибраного власником майстра можна запросити знову не раніше ніж за добу (без шквалу сповіщень). */
export const CLUB_REINVITE_REMOVED_MS = 86_400_000;

/** Клуби з живою співпрацею `club` (з переданих або всі). */
export async function liveClubIds(
  db: DbLike,
  now: Date = new Date(),
  among?: number[],
): Promise<Set<number>> {
  if (among && among.length === 0) return new Set();
  const rows = await db
    .selectDistinct({ id: partnerships.partnerId })
    .from(partnerships)
    .where(
      and(
        liveWhere('club', todayKyiv(now)),
        among ? inArray(partnerships.partnerId, among) : undefined,
      ),
    );
  return new Set(rows.map((r) => r.id));
}

/** Пари «клуб:майстер», де майстер підтверджений. */
async function acceptedPairs(db: DbLike, clubIds: number[]): Promise<Set<string>> {
  if (clubIds.length === 0) return new Set();
  const rows = await db
    .select({ partnerId: clubGms.partnerId, userId: clubGms.userId })
    .from(clubGms)
    .where(and(inArray(clubGms.partnerId, clubIds), eq(clubGms.status, 'accepted')));
  return new Set(rows.map((r) => `${r.partnerId}:${r.userId}`));
}

/** Видимі клуби ігор (для сторінки гри й карток). */
export async function loadVisibleClubs(
  db: DbLike,
  gameIds: number[],
  now: Date = new Date(),
): Promise<Map<number, GameClubsViewDto>> {
  const out = new Map<number, GameClubsViewDto>();
  if (gameIds.length === 0) return out;
  const rows = await db
    .select({
      gameId: gameClubs.gameId,
      partnerId: gameClubs.partnerId,
      main: gameClubs.main,
      name: partners.name,
      status: games.status,
      gmUserId: games.gmUserId,
    })
    .from(gameClubs)
    .innerJoin(partners, eq(partners.id, gameClubs.partnerId))
    .innerJoin(games, eq(games.id, gameClubs.gameId))
    .where(inArray(gameClubs.gameId, gameIds))
    .orderBy(asc(partners.name), asc(partners.id));
  if (rows.length === 0) return out;
  const clubIds = [...new Set(rows.map((r) => r.partnerId))];
  const live = await liveClubIds(db, now, clubIds);
  const accepted = await acceptedPairs(db, clubIds);
  for (const r of rows) {
    // Основний — лише поки майстер у клубі; партнерський — достатньо живої співпраці клубу.
    const visible =
      STARTED_STATUSES.includes(r.status) ||
      (live.has(r.partnerId) && (!r.main || accepted.has(`${r.partnerId}:${r.gmUserId}`)));
    if (!visible) continue;
    const view = out.get(r.gameId) ?? { main: null, partners: [] };
    const ref = { id: r.partnerId, name: r.name };
    if (r.main) view.main = ref;
    else view.partners.push(ref);
    out.set(r.gameId, view);
  }
  // Партнерські без видимого основного — показуємо першим як основний не будемо: лише як є.
  return out;
}

/**
 * Умова пошуку «ігри клубу `clubId`» (основний чи партнерський) з тим самим правилом видимості.
 * `live` — чи жива співпраця клубу зараз (рахується заздалегідь).
 */
export function clubSearchCondition(clubId: number, live: boolean) {
  const started = inArray(games.status, [...STARTED_STATUSES]);
  const tagged = sql`exists (select 1 from ${gameClubs} where ${gameClubs.gameId} = ${games.id} and ${gameClubs.partnerId} = ${clubId})`;
  const asPartner = sql`exists (select 1 from ${gameClubs} where ${gameClubs.gameId} = ${games.id} and ${gameClubs.partnerId} = ${clubId} and ${gameClubs.main} = false)`;
  const accepted = sql`exists (select 1 from ${clubGms} where ${clubGms.partnerId} = ${clubId} and ${clubGms.userId} = ${games.gmUserId} and ${clubGms.status} = 'accepted')`;
  return and(tagged, live ? or(started, asPartner, accepted) : started);
}

const personOf = (u: {
  publicId: string;
  nickname: string | null;
  avatarUrl: string | null;
}): ClubPersonDto => ({ publicId: u.publicId, nickname: u.nickname, avatarUrl: u.avatarUrl });

/** Користувач за нікнеймом або публічним id (лише активний і не заблокований). */
export async function findUserByHandle(
  db: DbLike,
  handle: string,
): Promise<{ id: number; publicId: string; nickname: string | null } | null> {
  const h = handle.trim().replace(/^@/, '');
  const pick = (cond: ReturnType<typeof eq>) =>
    db
      .select({ id: users.id, publicId: users.publicId, nickname: users.nickname })
      .from(users)
      .where(and(cond, eq(users.status, 'active'), eq(users.isBanned, false)))
      .limit(1);
  // Спершу точний публічний id, потім нікнейм — без двозначності.
  const [byId] = await pick(eq(users.publicId, h));
  if (byId) return byId;
  const [byNick] = await pick(eq(users.nickname, h));
  return byNick ?? null;
}

/** Клуб, яким володіє людина, інакше 404 (чужий клуб не відрізняємо від неіснуючого). */
export async function ownedClub(db: DbLike, clubId: number, userId: number) {
  const [club] = await db.select().from(partners).where(eq(partners.id, clubId));
  if (!club) throw new AppError(404, 'NOT_FOUND');
  if (club.ownerUserId === userId) return club;
  // Координатор (План 92) має ті самі розділи, що й власник (крім керування командою).
  const [member] = await db
    .select({ id: partnerMembers.userId })
    .from(partnerMembers)
    .where(and(eq(partnerMembers.partnerId, clubId), eq(partnerMembers.userId, userId)));
  if (!member) throw new AppError(404, 'NOT_FOUND');
  return club;
}

/**
 * Лише власник (не координатор): статус майстра клубу дає власник (План 84) — запрошення,
 * відповіді на заявки й зняття майстрів.
 */
async function strictOwnedClub(db: DbLike, clubId: number, userId: number) {
  const [club] = await db
    .select()
    .from(partners)
    .where(and(eq(partners.id, clubId), eq(partners.ownerUserId, userId)));
  if (!club) throw new AppError(404, 'NOT_FOUND');
  return club;
}

/** Роль людини в партнері: власник, координатор (з правом на профіль чи без) або `null`. */
export async function partnerRole(
  db: DbLike,
  partnerId: number,
  userId: number,
): Promise<{ role: 'owner' | 'coordinator'; canEditProfile: boolean } | null> {
  const [p] = await db
    .select({ ownerUserId: partners.ownerUserId })
    .from(partners)
    .where(eq(partners.id, partnerId));
  if (!p) return null;
  if (p.ownerUserId === userId) return { role: 'owner', canEditProfile: true };
  const [m] = await db
    .select({ canEditProfile: partnerMembers.canEditProfile })
    .from(partnerMembers)
    .where(and(eq(partnerMembers.partnerId, partnerId), eq(partnerMembers.userId, userId)));
  return m ? { role: 'coordinator', canEditProfile: m.canEditProfile } : null;
}

/** `GET /api/clubs/mine`: клуби людини-власника з майстрами (без відхилених давно — усі). */
export async function listOwnedClubs(
  deps: Pick<AppDeps, 'db'>,
  userId: number,
  now: Date = new Date(),
): Promise<{ items: OwnedClubDto[] }> {
  const clubs = await deps.db
    .select()
    .from(partners)
    .where(eq(partners.ownerUserId, userId))
    .orderBy(asc(partners.name), asc(partners.id));
  if (clubs.length === 0) return { items: [] };
  const ids = clubs.map((c) => c.id);
  const live = await liveClubIds(deps.db, now, ids);
  const gms = await deps.db
    .select({
      partnerId: clubGms.partnerId,
      status: clubGms.status,
      invitedAt: clubGms.invitedAt,
      publicId: users.publicId,
      nickname: users.nickname,
      avatarUrl: users.avatarUrl,
    })
    .from(clubGms)
    .innerJoin(users, eq(users.id, clubGms.userId))
    .where(
      and(
        inArray(clubGms.partnerId, ids),
        // Прибрані власником (відхилено без відповіді) — не показуємо.
        or(ne(clubGms.status, 'declined'), isNotNull(clubGms.respondedAt)),
      ),
    )
    .orderBy(asc(users.nickname), asc(users.id));
  return {
    items: clubs.map((c) => ({
      club: { id: c.id, name: c.name, city: c.city, logoUrl: c.logoUrl },
      live: live.has(c.id),
      gms: gms
        .filter((g) => g.partnerId === c.id)
        .map((g) => ({ gm: personOf(g), status: g.status, invitedAt: g.invitedAt.toISOString() })),
    })),
  };
}

/**
 * `POST /api/clubs/:id/gms` (власник): запросити майстра за нікнеймом чи публічним id.
 * Повтор для відхиленого — нове запрошення; уже запрошений чи підтверджений — без змін.
 * Себе — одразу «підтверджено».
 */
export async function inviteClubGm(
  deps: Pick<AppDeps, 'db' | 'env' | 'realtime'>,
  ownerId: number,
  clubId: number,
  body: unknown,
  now: Date = new Date(),
): Promise<{ items: OwnedClubDto[] }> {
  const { nickname } = clubInviteSchema.parse(body ?? {});
  const notes = await deps.db.transaction(async (tx) => {
    const club = await strictOwnedClub(tx, clubId, ownerId);
    // Запрошувати можна лише від імені клубу з живою співпрацею «клуб».
    if (!(await liveClubIds(tx, now, [clubId])).has(clubId)) {
      throw new AppError(400, 'VALIDATION', { reason: 'club_not_live' });
    }
    const gm = await findUserByHandle(tx, nickname);
    // Той, хто заблокував власника, для нього «не знайдений» (як і неіснуючий).
    const blocked =
      gm &&
      gm.id !== ownerId &&
      (
        await tx
          .select({ id: gmBlacklist.userId })
          .from(gmBlacklist)
          .where(and(eq(gmBlacklist.gmUserId, gm.id), eq(gmBlacklist.userId, ownerId)))
          .limit(1)
      ).length > 0;
    if (!gm || blocked) throw new AppError(404, 'NOT_FOUND', { reason: 'user' });
    const [prev] = await tx
      .select()
      .from(clubGms)
      .where(and(eq(clubGms.partnerId, clubId), eq(clubGms.userId, gm.id)))
      .for('update');
    if (prev && prev.status !== 'declined') return [];
    if (prev) {
      // Відхилив — не частіше ніж раз на 30 днів; прибраний власником (без відповіді) — раз на добу.
      const wait = prev.respondedAt
        ? prev.respondedAt.getTime() + CLUB_REINVITE_DAYS * 86_400_000
        : prev.invitedAt.getTime() + CLUB_REINVITE_REMOVED_MS;
      if (now.getTime() < wait) {
        throw new AppError(429, 'RATE_LIMITED', { reason: 'club_reinvite' });
      }
    }
    const self = gm.id === ownerId;
    const values = {
      status: self ? ('accepted' as const) : ('invited' as const),
      invitedAt: now,
      respondedAt: self ? now : null,
    };
    if (prev) {
      await tx
        .update(clubGms)
        .set(values)
        .where(and(eq(clubGms.partnerId, clubId), eq(clubGms.userId, gm.id)));
    } else {
      await tx.insert(clubGms).values({ partnerId: clubId, userId: gm.id, ...values });
    }
    if (self) return [];
    const [owner] = await tx
      .select({ publicId: users.publicId, nickname: users.nickname })
      .from(users)
      .where(eq(users.id, ownerId));
    const row = await createNotification(deps, tx, {
      userId: gm.id,
      type: 'club.gm_invited',
      category: 'games',
      params: { partnerName: club.name, actor: owner ?? undefined },
      entityType: null,
      entityId: null,
    });
    return row ? [row] : [];
  });
  emitNotificationsNew(deps, notes);
  return listOwnedClubs(deps, ownerId, now);
}

/** `DELETE /api/clubs/:id/gms/:publicId` (власник): прибрати майстра (будь-який стан). */
export async function removeClubGm(
  deps: Pick<AppDeps, 'db'>,
  ownerId: number,
  clubId: number,
  publicId: string,
  now: Date = new Date(),
): Promise<{ items: OwnedClubDto[] }> {
  await strictOwnedClub(deps.db, clubId, ownerId);
  const [gm] = await deps.db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.publicId, publicId));
  if (gm) {
    // Не видаляємо: «відхилено» без відповіді — слід для паузи перед повторним запрошенням.
    await deps.db
      .update(clubGms)
      .set({ status: 'declined', respondedAt: null })
      .where(and(eq(clubGms.partnerId, clubId), eq(clubGms.userId, gm.id)));
  }
  return listOwnedClubs(deps, ownerId, now);
}

/** `GET /api/clubs/memberships`: запрошення й клуби, де людина майстер. */
export async function listMemberships(
  deps: Pick<AppDeps, 'db'>,
  userId: number,
  now: Date = new Date(),
): Promise<{ items: ClubMembershipDto[] }> {
  const rows = await deps.db
    .select({
      id: partners.id,
      name: partners.name,
      city: partners.city,
      logoUrl: partners.logoUrl,
      ownerUserId: partners.ownerUserId,
      status: clubGms.status,
    })
    .from(clubGms)
    .innerJoin(partners, eq(partners.id, clubGms.partnerId))
    .where(
      and(
        eq(clubGms.userId, userId),
        inArray(clubGms.status, ['invited', 'requested', 'accepted']),
      ),
    )
    .orderBy(asc(partners.name), asc(partners.id));
  if (rows.length === 0) return { items: [] };
  const live = await liveClubIds(
    deps.db,
    now,
    rows.map((r) => r.id),
  );
  const ownerIds = [...new Set(rows.map((r) => r.ownerUserId).filter((x): x is number => !!x))];
  const owners = ownerIds.length
    ? await deps.db
        .select({
          id: users.id,
          publicId: users.publicId,
          nickname: users.nickname,
          avatarUrl: users.avatarUrl,
        })
        .from(users)
        .where(inArray(users.id, ownerIds))
    : [];
  return {
    items: rows.map((r) => {
      const o = owners.find((x) => x.id === r.ownerUserId);
      return {
        club: { id: r.id, name: r.name, city: r.city, logoUrl: r.logoUrl },
        owner: o ? personOf(o) : null,
        status: r.status as 'invited' | 'requested' | 'accepted',
        live: live.has(r.id),
      };
    }),
  };
}

/** `POST /api/clubs/:id/accept|decline` (майстер): відповісти на запрошення. */
export async function answerClubInvite(
  deps: Pick<AppDeps, 'db' | 'env' | 'realtime'>,
  userId: number,
  clubId: number,
  accept: boolean,
  now: Date = new Date(),
): Promise<{ items: ClubMembershipDto[] }> {
  const notes = await deps.db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(clubGms)
      .where(and(eq(clubGms.partnerId, clubId), eq(clubGms.userId, userId)))
      .for('update');
    if (!row || row.status !== 'invited') throw new AppError(404, 'NOT_FOUND');
    await tx
      .update(clubGms)
      .set({ status: accept ? 'accepted' : 'declined', respondedAt: now })
      .where(and(eq(clubGms.partnerId, clubId), eq(clubGms.userId, userId)));
    const [club] = await tx.select().from(partners).where(eq(partners.id, clubId));
    if (!club?.ownerUserId || club.ownerUserId === userId) return [];
    const [gm] = await tx
      .select({ publicId: users.publicId, nickname: users.nickname })
      .from(users)
      .where(eq(users.id, userId));
    const note = await createNotification(deps, tx, {
      userId: club.ownerUserId,
      type: 'club.gm_answered',
      category: 'games',
      params: { partnerName: club.name, accepted: accept, actor: gm ?? undefined },
      entityType: null,
      entityId: null,
    });
    return note ? [note] : [];
  });
  emitNotificationsNew(deps, notes);
  return listMemberships(deps, userId, now);
}

/** `DELETE /api/clubs/:id/membership` (майстер): вийти з клубу. */
export async function leaveClub(
  deps: Pick<AppDeps, 'db'>,
  userId: number,
  clubId: number,
  now: Date = new Date(),
): Promise<{ items: ClubMembershipDto[] }> {
  const where = and(eq(clubGms.partnerId, clubId), eq(clubGms.userId, userId));
  const [row] = await deps.db.select().from(clubGms).where(where);
  if (row?.status === 'requested') {
    // Скасував власну заявку — рядка просто немає (можна подати знову).
    await deps.db.delete(clubGms).where(where);
  } else if (row) {
    // Вийшов сам — як відхилив: повторне запрошення не раніше ніж за 30 днів.
    await deps.db.update(clubGms).set({ status: 'declined', respondedAt: now }).where(where);
  }
  return listMemberships(deps, userId, now);
}

/** Клуби, які майстер може обрати для гри: підтверджений і співпраця жива. */
async function selectableClubs(db: DbLike, userId: number, now: Date) {
  const rows = await db
    .select({ id: partners.id, name: partners.name })
    .from(clubGms)
    .innerJoin(partners, eq(partners.id, clubGms.partnerId))
    .where(and(eq(clubGms.userId, userId), eq(clubGms.status, 'accepted')))
    .orderBy(asc(partners.name), asc(partners.id));
  const live = await liveClubIds(
    db,
    now,
    rows.map((r) => r.id),
  );
  return rows.filter((r) => live.has(r.id));
}

/** `GET /api/clubs/options`: з чого обирати у формі нової гри. */
export async function clubOptions(
  deps: Pick<AppDeps, 'db'>,
  userId: number,
  now: Date = new Date(),
): Promise<GameClubsDto> {
  return {
    mainId: null,
    partnerIds: [],
    options: await selectableClubs(deps.db, userId, now),
    partnerOptions: await liveClubRefs(deps.db, now),
  };
}

/** Усі клуби з живою співпрацею (для партнерських клубів гри — без обмежень). */
async function liveClubRefs(db: DbLike, now: Date) {
  const live = [...(await liveClubIds(db, now))];
  if (live.length === 0) return [];
  return db
    .select({ id: partners.id, name: partners.name })
    .from(partners)
    .where(inArray(partners.id, live))
    .orderBy(asc(partners.name), asc(partners.id));
}

async function gameOfGm(db: DbLike, gameId: number, userId: number, lock = false) {
  const q = db
    .select({ id: games.id, gmUserId: games.gmUserId, status: games.status })
    .from(games)
    .where(eq(games.id, gameId));
  const [game] = lock ? await q.for('update') : await q;
  if (!game) throw new AppError(404, 'NOT_FOUND');
  if (game.gmUserId !== userId) throw new AppError(403, 'FORBIDDEN');
  return game;
}

async function currentGameClubs(db: DbLike, gameId: number) {
  return db
    .select({ partnerId: gameClubs.partnerId, main: gameClubs.main, name: partners.name })
    .from(gameClubs)
    .innerJoin(partners, eq(partners.id, gameClubs.partnerId))
    .where(eq(gameClubs.gameId, gameId))
    .orderBy(asc(partners.name));
}

/** `GET /api/games/:id/clubs` (майстер гри): обране й з чого обирати. */
export async function getGameClubs(
  deps: Pick<AppDeps, 'db'>,
  userId: number,
  gameId: number,
  now: Date = new Date(),
): Promise<GameClubsDto> {
  await gameOfGm(deps.db, gameId, userId);
  const current = await currentGameClubs(deps.db, gameId);
  const options = await selectableClubs(deps.db, userId, now);
  const partnerOptions = await liveClubRefs(deps.db, now);
  // Обрані раніше (зокрема з уже неживих клубів) — теж у списках, щоб форма їх не загубила.
  for (const c of current) {
    const list = c.main ? options : partnerOptions;
    if (!list.some((o) => o.id === c.partnerId)) list.push({ id: c.partnerId, name: c.name });
  }
  return {
    mainId: current.find((c) => c.main)?.partnerId ?? null,
    partnerIds: current.filter((c) => !c.main).map((c) => c.partnerId),
    options,
    partnerOptions,
  };
}

/**
 * `PUT /api/games/:id/clubs` (майстер гри). Нові клуби — лише з тих, де майстер підтверджений і
 * співпраця жива; уже обрані раніше лишаються дозволеними (форма не губить старі позначки).
 */
export async function setGameClubs(
  deps: Pick<AppDeps, 'db'>,
  userId: number,
  gameId: number,
  body: unknown,
  now: Date = new Date(),
): Promise<GameClubsDto> {
  const input = gameClubsInputSchema.parse(body ?? {});
  await deps.db.transaction(async (tx) => {
    // Лок рядка гри: паралельні збереження не впадуть на дублікаті ключа.
    const game = await gameOfGm(tx, gameId, userId, true);
    const current = await currentGameClubs(tx, gameId);
    // Нові клуби — лише для ігор, що ще не почались (почата гра зберігає позначку назавжди).
    const canAdd = !STARTED_STATUSES.includes(game.status);
    const kept = current.map((c) => c.partnerId);
    // Основний — клуби, де майстер підтверджений; партнерські — будь-які живі клуби.
    const allowedMain = new Set([
      ...(canAdd ? (await selectableClubs(tx, userId, now)).map((c) => c.id) : []),
      ...kept,
    ]);
    const allowedPartners = new Set([
      ...(canAdd ? [...(await liveClubIds(tx, now))] : []),
      ...kept,
    ]);
    const wanted = [...(input.mainId === null ? [] : [input.mainId]), ...input.partnerIds];
    if (
      (input.mainId !== null && !allowedMain.has(input.mainId)) ||
      input.partnerIds.some((id) => !allowedPartners.has(id))
    ) {
      throw new AppError(400, 'VALIDATION', { field: 'clubs', reason: 'not_your_club' });
    }
    await tx.delete(gameClubs).where(eq(gameClubs.gameId, gameId));
    if (wanted.length) {
      await tx
        .insert(gameClubs)
        .values(
          wanted.map((partnerId) => ({ gameId, partnerId, main: partnerId === input.mainId })),
        );
    }
  });
  return getGameClubs(deps, userId, gameId, now);
}

/** Чи має людина щось про клуби (пункт меню «Мої клуби»). */
export async function hasClubs(db: DbLike, userId: number): Promise<boolean> {
  const [owned] = await db
    .select({ id: partners.id })
    .from(partners)
    .where(eq(partners.ownerUserId, userId))
    .limit(1);
  if (owned) return true;
  const [member] = await db
    .select({ id: clubGms.partnerId })
    .from(clubGms)
    .where(
      and(
        eq(clubGms.userId, userId),
        inArray(clubGms.status, ['invited', 'requested', 'accepted']),
      ),
    )
    .limit(1);
  return !!member;
}

/** `GET /api/clubs/:id` (публічно): назва клубу для плашки пошуку — лише клуб із співпрацею «клуб». */
export async function publicClubName(
  deps: Pick<AppDeps, 'db'>,
  clubId: number,
): Promise<{ id: number; name: string }> {
  const [row] = await deps.db
    .selectDistinct({ id: partners.id, name: partners.name })
    .from(partners)
    .innerJoin(partnerships, eq(partnerships.partnerId, partners.id))
    .where(and(eq(partners.id, clubId), eq(partnerships.type, 'club')))
    .limit(1);
  if (!row) throw new AppError(404, 'NOT_FOUND');
  return row;
}

/** `GET /api/clubs/live`: клуби з живою співпрацею і мій стан у кожному (подати заявку). */
export async function listLiveClubs(
  deps: Pick<AppDeps, 'db'>,
  userId: number,
  now: Date = new Date(),
): Promise<{ items: LiveClubDto[] }> {
  const live = [...(await liveClubIds(deps.db, now))];
  if (live.length === 0) return { items: [] };
  const clubs = await deps.db
    .select()
    .from(partners)
    .where(inArray(partners.id, live))
    .orderBy(asc(partners.name), asc(partners.id));
  const mine = await deps.db
    .select({ partnerId: clubGms.partnerId, status: clubGms.status })
    .from(clubGms)
    .where(and(eq(clubGms.userId, userId), inArray(clubGms.partnerId, live)));
  return {
    items: clubs.map((c) => {
      const status = mine.find((m) => m.partnerId === c.id)?.status;
      return {
        club: { id: c.id, name: c.name, city: c.city, logoUrl: c.logoUrl },
        ...(status ? { myStatus: status } : {}),
        ...(c.ownerUserId === userId ? { mine: true as const } : {}),
      };
    }),
  };
}

/**
 * `POST /api/clubs/:id/request` (майстер): заявка в майстри клубу. Лише клуб із живою
 * співпрацею й власником; після відмови — не раніше ніж за 30 днів. Власнику — сповіщення.
 */
export async function requestClubMembership(
  deps: Pick<AppDeps, 'db' | 'env' | 'realtime'>,
  userId: number,
  clubId: number,
  now: Date = new Date(),
): Promise<{ items: LiveClubDto[] }> {
  const notes = await deps.db.transaction(async (tx) => {
    const [club] = await tx.select().from(partners).where(eq(partners.id, clubId));
    if (!club || !(await liveClubIds(tx, now, [clubId])).has(clubId)) {
      throw new AppError(404, 'NOT_FOUND');
    }
    if (!club.ownerUserId) {
      throw new AppError(400, 'VALIDATION', { reason: 'club_without_owner' });
    }
    const [prev] = await tx
      .select()
      .from(clubGms)
      .where(and(eq(clubGms.partnerId, clubId), eq(clubGms.userId, userId)))
      .for('update');
    if (prev && prev.status !== 'declined') return [];
    if (prev) {
      const wait = (prev.respondedAt ?? prev.invitedAt).getTime() + CLUB_REINVITE_DAYS * 86_400_000;
      if (now.getTime() < wait)
        throw new AppError(429, 'RATE_LIMITED', { reason: 'club_reinvite' });
    }
    const self = club.ownerUserId === userId;
    const values = {
      status: self ? ('accepted' as const) : ('requested' as const),
      invitedAt: now,
      respondedAt: self ? now : null,
    };
    if (prev) {
      await tx
        .update(clubGms)
        .set(values)
        .where(and(eq(clubGms.partnerId, clubId), eq(clubGms.userId, userId)));
    } else {
      await tx.insert(clubGms).values({ partnerId: clubId, userId, ...values });
    }
    if (self) return [];
    const [gm] = await tx
      .select({ publicId: users.publicId, nickname: users.nickname })
      .from(users)
      .where(eq(users.id, userId));
    const note = await createNotification(deps, tx, {
      userId: club.ownerUserId,
      type: 'club.gm_requested',
      category: 'games',
      params: { partnerName: club.name, actor: gm ?? undefined },
      entityType: null,
      entityId: null,
    });
    return note ? [note] : [];
  });
  emitNotificationsNew(deps, notes);
  return listLiveClubs(deps, userId, now);
}

/** `POST /api/clubs/:id/gms/:publicId/accept|decline` (власник): відповісти на заявку майстра. */
export async function answerClubRequest(
  deps: Pick<AppDeps, 'db' | 'env' | 'realtime'>,
  ownerId: number,
  clubId: number,
  publicId: string,
  accept: boolean,
  now: Date = new Date(),
): Promise<{ items: OwnedClubDto[] }> {
  const notes = await deps.db.transaction(async (tx) => {
    const club = await strictOwnedClub(tx, clubId, ownerId);
    const [gm] = await tx.select({ id: users.id }).from(users).where(eq(users.publicId, publicId));
    if (!gm) throw new AppError(404, 'NOT_FOUND');
    const where = and(eq(clubGms.partnerId, clubId), eq(clubGms.userId, gm.id));
    const [row] = await tx.select().from(clubGms).where(where).for('update');
    if (!row || row.status !== 'requested') throw new AppError(404, 'NOT_FOUND');
    await tx
      .update(clubGms)
      .set({ status: accept ? 'accepted' : 'declined', respondedAt: now })
      .where(where);
    const [owner] = await tx
      .select({ publicId: users.publicId, nickname: users.nickname })
      .from(users)
      .where(eq(users.id, ownerId));
    const note = await createNotification(deps, tx, {
      userId: gm.id,
      type: 'club.request_answered',
      category: 'games',
      params: { partnerName: club.name, accepted: accept, actor: owner ?? undefined },
      entityType: null,
      entityId: null,
    });
    return note ? [note] : [];
  });
  emitNotificationsNew(deps, notes);
  return listOwnedClubs(deps, ownerId, now);
}
