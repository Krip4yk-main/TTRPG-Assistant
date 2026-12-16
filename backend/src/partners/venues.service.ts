import { and, asc, eq, gte, inArray, sql } from 'drizzle-orm';
import {
  QUIET_WINDOWS_MAX,
  dayNumber,
  quietWindowInputSchema,
  toZoned,
  venueOffersQuerySchema,
  venueOffersVisibilitySchema,
  weekdayOf,
  type QuietWindowDto,
  type VenueOfferDto,
  type VenueOffersDto,
  VENUE_HIDDEN_DAYS,
  VENUE_STALE_DAYS,
  gameVenueInputSchema,
  venueAnswerSchema,
  venueInputSchema,
  type GameStatus,
  type GameVenueChoiceDto,
  type GameVenueDto,
  type OwnedVenueDto,
  type VenueDto,
} from '@nri/shared';
import type { AppDeps } from '../app.js';
import type { Tx } from '../applications/applications.rules.js';
import type { Db } from '../db/client.js';
import {
  gameSessions,
  gameVenues,
  games,
  partners,
  partnerships,
  users,
  venueQuietWindows,
  venues,
} from '../db/schema/index.js';
import { isCoGm } from '../members/co-gm.js';
import { AppError } from '../http/errors.js';
import {
  createNotification,
  emitNotificationsNew,
  type NotificationRow,
} from '../notifications/notifications.service.js';
import { STARTED_STATUSES, ownedClub } from './clubs.service.js';
import { liveWhere, todayKyiv } from './partners.service.js';

type DbLike = Db | Tx;
type PartnerRow = typeof partners.$inferSelect;
type VenueRow = typeof venues.$inferSelect;
const DAY_MS = 86_400_000;
/** Ігри, для яких заклад ще має сенс (не завершені й не скасовані). */
const ACTIVE_GAME: GameStatus[] = ['draft', 'recruiting', 'started', 'paused'];

/** Заклади з живою співпрацею «Заклад». */
export async function liveVenueIds(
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
        liveWhere('venue', todayKyiv(now)),
        among ? inArray(partnerships.partnerId, among) : undefined,
      ),
    );
  return new Set(rows.map((r) => r.id));
}

const ageDays = (v: VenueRow, now: Date) => (now.getTime() - v.dataUpdatedAt.getTime()) / DAY_MS;

const hhmm = (min: number) =>
  `${String(Math.floor(min / 60) % 24).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
type QuietRow = typeof venueQuietWindows.$inferSelect;
const toQuietDto = (q: QuietRow): QuietWindowDto => ({
  id: q.id,
  weekday: q.weekday,
  start: hhmm(q.startMin),
  end: q.endMin === 1440 ? '24:00' : hhmm(q.endMin),
  offer: q.offer,
  until: q.until,
});

/** Тихі години закладів; `activeOnly` — лише чинні (без минулого `until`). */
async function quietOf(
  db: DbLike,
  partnerIds: number[],
  now: Date,
  activeOnly = true,
): Promise<Map<number, QuietRow[]>> {
  const out = new Map<number, QuietRow[]>();
  if (partnerIds.length === 0) return out;
  const today = todayKyiv(now);
  const rows = await db
    .select()
    .from(venueQuietWindows)
    .where(inArray(venueQuietWindows.partnerId, partnerIds))
    .orderBy(asc(venueQuietWindows.weekday), asc(venueQuietWindows.startMin));
  for (const r of rows) {
    if (activeOnly && r.until !== null && r.until < today) continue;
    const list = out.get(r.partnerId) ?? [];
    list.push(r);
    out.set(r.partnerId, list);
  }
  return out;
}

const toVenueDto = (p: PartnerRow, v: VenueRow, now: Date, quiet: QuietRow[] = []): VenueDto => ({
  id: p.id,
  name: p.name,
  city: p.city,
  address: v.address,
  hours: v.hours,
  conditions: v.conditions,
  tablesCount: v.tablesCount,
  dataUpdatedAt: v.dataUpdatedAt.toISOString(),
  stale: ageDays(v, now) > VENUE_STALE_DAYS,
  quiet: quiet.map(toQuietDto),
  contacts: p.contacts,
});

const sameCity = (a: string | null, b: string | null) =>
  !!a && !!b && a.trim().toLocaleLowerCase('uk') === b.trim().toLocaleLowerCase('uk');

/** `GET /api/clubs/:id/venue` (власник закладу): дані й запити столів (свіжі — першими). */
export async function getOwnedVenue(
  deps: Pick<AppDeps, 'db'>,
  ownerId: number,
  clubId: number,
  now: Date = new Date(),
): Promise<OwnedVenueDto> {
  const partner = await ownedClub(deps.db, clubId, ownerId);
  const [v] = await deps.db.select().from(venues).where(eq(venues.partnerId, clubId));
  const live = (await liveVenueIds(deps.db, now, [clubId])).has(clubId);
  const rows = await deps.db
    .select({
      gv: gameVenues,
      title: games.title,
      gameStatus: games.status,
      format: games.format,
      gameCity: games.city,
      publicId: users.publicId,
      nickname: users.nickname,
      next: sql<
        string | null
      >`(select min(${gameSessions.startsAt}) from ${gameSessions} where ${gameSessions.gameId} = ${games.id} and ${gameSessions.status} = 'scheduled' and ${gameSessions.startsAt} >= ${now})`,
    })
    .from(gameVenues)
    .innerJoin(games, eq(games.id, gameVenues.gameId))
    .innerJoin(users, eq(users.id, games.gmUserId))
    .where(
      and(
        eq(gameVenues.partnerId, clubId),
        // Завершені й скасовані ігри — уже не запити.
        inArray(games.status, ACTIVE_GAME),
      ),
    )
    .orderBy(asc(gameVenues.status), asc(gameVenues.requestedAt));
  const quiet = (await quietOf(deps.db, [clubId], now, false)).get(clubId) ?? [];
  return {
    venue: v ? toVenueDto(partner, v, now, quiet) : null,
    live,
    // Гру перевели в онлайн чи в інше місто — запит більше не стосується закладу.
    requests: rows
      .filter((r) => r.format === 'offline' && sameCity(r.gameCity, partner.city))
      .map((r) => ({
        gameId: r.gv.gameId,
        gameTitle: r.title,
        draft: r.gameStatus === 'draft',
        gm: { publicId: r.publicId, nickname: r.nickname },
        nextSessionAt: r.next ? new Date(r.next).toISOString() : null,
        status: r.gv.status,
        note: r.gv.note,
        answer: r.gv.answer,
        phone: r.gv.phone,
        requestedAt: r.gv.requestedAt.toISOString(),
      })),
  };
}

/** `PUT /api/clubs/:id/venue` (власник): дані закладу; збереження оновлює дату перевірки. */
export async function saveVenue(
  deps: Pick<AppDeps, 'db'>,
  ownerId: number,
  clubId: number,
  body: unknown,
  now: Date = new Date(),
): Promise<OwnedVenueDto> {
  const input = venueInputSchema.parse(body ?? {});
  await ownedClub(deps.db, clubId, ownerId);
  await deps.db
    .insert(venues)
    .values({ partnerId: clubId, ...input, dataUpdatedAt: now })
    .onDuplicateKeyUpdate({ set: { ...input, dataUpdatedAt: now } });
  return getOwnedVenue(deps, ownerId, clubId, now);
}

/** `POST /api/clubs/:id/venue/fresh` (власник): «Дані актуальні» — без змін, лише дата. */
export async function confirmVenueFresh(
  deps: Pick<AppDeps, 'db'>,
  ownerId: number,
  clubId: number,
  now: Date = new Date(),
): Promise<OwnedVenueDto> {
  await ownedClub(deps.db, clubId, ownerId);
  await deps.db.update(venues).set({ dataUpdatedAt: now }).where(eq(venues.partnerId, clubId));
  return getOwnedVenue(deps, ownerId, clubId, now);
}

/** `POST /api/clubs/:id/venue/requests/:gameId` (власник): підтвердити чи відхилити стіл. */
export async function answerVenueRequest(
  deps: Pick<AppDeps, 'db' | 'env' | 'realtime'>,
  ownerId: number,
  clubId: number,
  gameId: number,
  body: unknown,
  now: Date = new Date(),
): Promise<OwnedVenueDto> {
  const { confirm, answer } = venueAnswerSchema.parse(body ?? {});
  const notes = await deps.db.transaction(async (tx) => {
    const club = await ownedClub(tx, clubId, ownerId);
    const where = and(eq(gameVenues.gameId, gameId), eq(gameVenues.partnerId, clubId));
    const [row] = await tx.select().from(gameVenues).where(where).for('update');
    if (!row) throw new AppError(404, 'NOT_FOUND');
    const [game] = await tx
      .select({ title: games.title, gmUserId: games.gmUserId, status: games.status })
      .from(games)
      .where(eq(games.id, gameId));
    // Завершена чи скасована гра — відповідати вже нема на що.
    if (!game || !ACTIVE_GAME.includes(game.status)) throw new AppError(404, 'NOT_FOUND');
    const status = confirm ? ('confirmed' as const) : ('declined' as const);
    // Та сама відповідь удруге — без змін і без повторного сповіщення.
    if (row.status === status && row.answer === answer) return [];
    await tx.update(gameVenues).set({ status, answer, answeredAt: now }).where(where);
    const note = await createNotification(deps, tx, {
      userId: game.gmUserId,
      type: 'venue.table_answered',
      category: 'games',
      params: {
        gameId,
        gameTitle: game.title,
        partnerName: club.name,
        accepted: confirm,
        ...(answer ? { reason: answer } : {}),
      },
      entityType: 'game',
      entityId: gameId,
    });
    return note ? [note] : [];
  });
  emitNotificationsNew(deps, notes);
  return getOwnedVenue(deps, ownerId, clubId, now);
}

/** Гра майстра (лише майстер гри, не співмайстер). */
async function gameOfGm(db: DbLike, gameId: number, userId: number, lock = false) {
  const q = db
    .select({
      id: games.id,
      gmUserId: games.gmUserId,
      title: games.title,
      format: games.format,
      city: games.city,
      status: games.status,
    })
    .from(games)
    .where(eq(games.id, gameId));
  const [game] = lock ? await q.for('update') : await q;
  if (!game) throw new AppError(404, 'NOT_FOUND');
  if (game.gmUserId !== userId) throw new AppError(403, 'FORBIDDEN');
  return game;
}

/** Заклади, які можна обрати: жива співпраця, те саме місто, дані не старші за 90 днів. */
async function venueOptions(db: DbLike, city: string | null, now: Date): Promise<VenueDto[]> {
  if (!city) return [];
  const live = [...(await liveVenueIds(db, now))];
  if (live.length === 0) return [];
  const rows = await db
    .select({ p: partners, v: venues })
    .from(venues)
    .innerJoin(partners, eq(partners.id, venues.partnerId))
    .where(
      and(
        inArray(venues.partnerId, live),
        gte(venues.dataUpdatedAt, new Date(now.getTime() - VENUE_HIDDEN_DAYS * DAY_MS)),
      ),
    )
    .orderBy(asc(partners.name), asc(partners.id));
  const inCity = rows.filter((r) => sameCity(r.p.city, city));
  const quiet = await quietOf(
    db,
    inCity.map((r) => r.p.id),
    now,
  );
  return inCity.map((r) => toVenueDto(r.p, r.v, now, quiet.get(r.p.id) ?? []));
}

async function gameVenueRow(db: DbLike, gameId: number, now: Date): Promise<GameVenueDto | null> {
  const [row] = await db
    .select({ gv: gameVenues, p: partners, v: venues })
    .from(gameVenues)
    .innerJoin(partners, eq(partners.id, gameVenues.partnerId))
    .innerJoin(venues, eq(venues.partnerId, gameVenues.partnerId))
    .where(eq(gameVenues.gameId, gameId));
  if (!row) return null;
  return {
    venue: toVenueDto(row.p, row.v, now),
    status: row.gv.status,
    note: row.gv.note,
    answer: row.gv.answer,
    phone: row.gv.phone,
  };
}

/** `GET /api/games/:id/venue` (майстер гри): обране й з чого обирати. */
export async function getGameVenueChoice(
  deps: Pick<AppDeps, 'db'>,
  userId: number,
  gameId: number,
  now: Date = new Date(),
): Promise<GameVenueChoiceDto> {
  const game = await gameOfGm(deps.db, gameId, userId);
  return {
    current: await gameVenueRow(deps.db, gameId, now),
    options: game.format === 'offline' ? await venueOptions(deps.db, game.city, now) : [],
  };
}

/**
 * `PUT /api/games/:id/venue` (майстер гри): обрати заклад (запит столу — власнику сповіщення),
 * змінити примітку (той самий заклад — стан лишається) чи прибрати (`venueId: null`).
 */
export async function setGameVenue(
  deps: Pick<AppDeps, 'db' | 'env' | 'realtime'>,
  userId: number,
  gameId: number,
  body: unknown,
  now: Date = new Date(),
): Promise<GameVenueChoiceDto> {
  const { venueId, note, phone } = gameVenueInputSchema.parse(body ?? {});
  const notes = await deps.db.transaction(async (tx) => {
    const game = await gameOfGm(tx, gameId, userId, true);
    const [current] = await tx.select().from(gameVenues).where(eq(gameVenues.gameId, gameId));
    const [gm] = await tx
      .select({ publicId: users.publicId, nickname: users.nickname })
      .from(users)
      .where(eq(users.id, userId));
    const out: NotificationRow[] = [];
    /** Сповіщення власнику закладу `partnerId`. */
    const tell = async (
      partnerId: number,
      type: 'venue.table_requested' | 'venue.table_released',
    ) => {
      const [venue] = await tx.select().from(partners).where(eq(partners.id, partnerId));
      if (!venue?.ownerUserId) return;
      const row = await createNotification(deps, tx, {
        userId: venue.ownerUserId,
        type,
        category: 'games',
        params: {
          gameId,
          gameTitle: game.title,
          partnerName: venue.name,
          partnerId,
          actor: gm ?? undefined,
        },
        entityType: 'game',
        entityId: gameId,
      });
      if (row) out.push(row);
    };
    const release = async () => {
      // Стіл був запитаний чи підтверджений — заклад має знати, що він вільний.
      if (current && current.status !== 'declined')
        await tell(current.partnerId, 'venue.table_released');
    };
    if (venueId === null) {
      await tx.delete(gameVenues).where(eq(gameVenues.gameId, gameId));
      await release();
      return out;
    }
    // Той самий заклад, не відхилений — лише примітка (стан лишається).
    if (current?.partnerId === venueId && current.status !== 'declined') {
      await tx.update(gameVenues).set({ note, phone }).where(eq(gameVenues.gameId, gameId));
      return out;
    }
    if (!ACTIVE_GAME.includes(game.status)) {
      throw new AppError(400, 'VALIDATION', { field: 'venueId', reason: 'game_closed' });
    }
    if (game.format !== 'offline') {
      throw new AppError(400, 'VALIDATION', { field: 'venueId', reason: 'not_offline' });
    }
    const options = await venueOptions(tx, game.city, now);
    if (!options.some((o) => o.id === venueId)) {
      throw new AppError(400, 'VALIDATION', { field: 'venueId', reason: 'not_available' });
    }
    if (current && current.partnerId !== venueId) await release();
    const values = {
      partnerId: venueId,
      status: 'requested' as const,
      note,
      phone,
      answer: '',
      requestedAt: now,
      answeredAt: null,
    };
    await tx
      .insert(gameVenues)
      .values({ gameId, ...values })
      .onDuplicateKeyUpdate({ set: values });
    // Новий заклад чи повторний запит після відмови — власнику запит.
    await tell(venueId, 'venue.table_requested');
    return out;
  });
  emitNotificationsNew(deps, notes);
  return getGameVenueChoice(deps, userId, gameId, now);
}

/**
 * Заклад гри для сторінки гри: показуємо, якщо співпраця жива або гра вже почалась;
 * відхилений — лише майстрові.
 */
export async function visibleGameVenue(
  db: DbLike,
  game: { id: number; status: GameStatus; format: string; city: string | null },
  isGm: boolean,
  now: Date = new Date(),
): Promise<GameVenueDto | null> {
  const row = await gameVenueRow(db, game.id, now);
  if (!row) return null;
  // Гру перевели в онлайн чи в інше місто — старий заклад не показуємо.
  if (game.format !== 'offline' || !sameCity(game.city, row.venue.city)) return null;
  if (row.status === 'declined' && !isGm) return null;
  const live = (await liveVenueIds(db, now, [row.venue.id])).has(row.venue.id);
  if (!live && !STARTED_STATUSES.includes(game.status)) return null;
  // Примітка майстра й відповідь закладу — лише для майстра.
  // Телефон майстра — лише закладу й самому майстрові.
  return isGm ? row : { ...row, note: '', answer: '', phone: null };
}

/** `POST /api/clubs/:id/venue/quiet` (власник): додати вікно тихих годин (до 30). */
export async function addQuietWindow(
  deps: Pick<AppDeps, 'db'>,
  ownerId: number,
  clubId: number,
  body: unknown,
  now: Date = new Date(),
): Promise<OwnedVenueDto> {
  const input = quietWindowInputSchema.parse(body ?? {});
  await ownedClub(deps.db, clubId, ownerId);
  const existing = await deps.db
    .select({ id: venueQuietWindows.id })
    .from(venueQuietWindows)
    .where(eq(venueQuietWindows.partnerId, clubId));
  if (existing.length >= QUIET_WINDOWS_MAX) {
    throw new AppError(400, 'VALIDATION', { reason: 'too_many' });
  }
  const toMin = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
  await deps.db.insert(venueQuietWindows).values({
    partnerId: clubId,
    weekday: input.weekday,
    startMin: toMin(input.start),
    endMin: input.end === '24:00' || input.end === '00:00' ? 1440 : toMin(input.end),
    offer: input.offer,
    until: input.until,
  });
  return getOwnedVenue(deps, ownerId, clubId, now);
}

/** `DELETE /api/clubs/:id/venue/quiet/:windowId` (власник). */
export async function deleteQuietWindow(
  deps: Pick<AppDeps, 'db'>,
  ownerId: number,
  clubId: number,
  windowId: number,
  now: Date = new Date(),
): Promise<OwnedVenueDto> {
  await ownedClub(deps.db, clubId, ownerId);
  await deps.db
    .delete(venueQuietWindows)
    .where(and(eq(venueQuietWindows.id, windowId), eq(venueQuietWindows.partnerId, clubId)));
  return getOwnedVenue(deps, ownerId, clubId, now);
}

const KYIV = 'Europe/Kyiv';
/** Хвилина «від початку епохи днів» за Києвом і дата `YYYY-MM-DD`. */
function kyivPoint(d: Date): { abs: number; day: number; date: string } {
  const z = toZoned(d, KYIV);
  const day = dayNumber(z.year, z.month, z.day);
  const date = `${z.year}-${String(z.month).padStart(2, '0')}-${String(z.day).padStart(2, '0')}`;
  return { abs: day * 1440 + z.hour * 60 + z.minute, day, date };
}

/** Чи перетинає вікно `q` проміжок [start, end) (за Києвом). */
function overlaps(q: QuietRow, start: Date, end: Date): boolean {
  const s = kyivPoint(start);
  const e = kyivPoint(end);
  if (q.until !== null && s.date > q.until) return false;
  for (let day = s.day; day <= e.day; day++) {
    const { year, month, day: dd } = fromDay(day);
    if (weekdayOf(year, month, dd) !== q.weekday) continue;
    const a = day * 1440 + q.startMin;
    const b = day * 1440 + q.endMin;
    if (a < e.abs && b > s.abs) return true;
  }
  return false;
}

function fromDay(n: number): { year: number; month: number; day: number } {
  const d = new Date(n * 86_400_000);
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

async function canManageOffers(
  db: DbLike,
  game: { id: number; gmUserId: number },
  userId?: number,
) {
  if (userId === undefined) return false;
  return game.gmUserId === userId || (await isCoGm(db, game.id, userId));
}

/**
 * `POST /api/games/:id/venue-offers` {starts}: для кожного варіанта часу — усі пропозиції
 * закладів міста офлайн-гри, чиї тихі години перетинають варіант (тривалість — з гри).
 * Порядок: обраний для гри заклад першим, далі за назвою. Без обмеження кількості.
 */
export async function venueOffers(
  deps: Pick<AppDeps, 'db'>,
  viewerId: number | undefined,
  gameId: number,
  body: unknown,
  now: Date = new Date(),
): Promise<VenueOffersDto> {
  const { starts } = venueOffersQuerySchema.parse(body ?? {});
  const [game] = await deps.db
    .select({
      id: games.id,
      gmUserId: games.gmUserId,
      format: games.format,
      city: games.city,
      duration: games.durationMinutes,
      hidden: games.venueOffersHidden,
      status: games.status,
      publishedAt: games.publishedAt,
    })
    .from(games)
    .where(eq(games.id, gameId));
  if (!game) throw new AppError(404, 'NOT_FOUND');
  const canHide = await canManageOffers(deps.db, game, viewerId);
  if ((game.status === 'draft' || game.publishedAt === null) && game.gmUserId !== viewerId) {
    throw new AppError(404, 'NOT_FOUND');
  }
  const empty = {
    hidden: game.hidden,
    canHide,
    items: starts.map((start) => ({ start, offers: [] })),
  };
  if (game.format !== 'offline' || (game.hidden && !canHide)) return empty;
  const options = await venueOptions(deps.db, game.city, now);
  if (options.length === 0) return empty;
  const [chosen] = await deps.db
    .select({ id: gameVenues.partnerId })
    .from(gameVenues)
    .where(eq(gameVenues.gameId, gameId));
  const quiet = await quietOf(
    deps.db,
    options.map((o) => o.id),
    now,
  );
  const ordered = [...options].sort(
    (a, b) => Number(b.id === chosen?.id) - Number(a.id === chosen?.id),
  );
  const duration = (game.duration ?? 180) * 60_000;
  return {
    hidden: game.hidden,
    canHide,
    items: starts.map((start) => {
      const s = new Date(start);
      const e = new Date(s.getTime() + duration);
      const offers: VenueOfferDto[] = [];
      for (const v of ordered) {
        const q = (quiet.get(v.id) ?? []).find((w) => overlaps(w, s, e));
        if (!q) continue;
        const dto = toQuietDto(q);
        offers.push({
          venueId: v.id,
          name: v.name,
          address: v.address,
          offer: q.offer,
          weekday: q.weekday,
          start: dto.start,
          end: dto.end,
        });
      }
      return { start, offers };
    }),
  };
}

/** `PUT /api/games/:id/venue-offers` {hidden}: майстер чи співмайстер ховає пропозиції. */
export async function setVenueOffersHidden(
  deps: Pick<AppDeps, 'db'>,
  userId: number,
  gameId: number,
  body: unknown,
): Promise<{ hidden: boolean }> {
  const { hidden } = venueOffersVisibilitySchema.parse(body ?? {});
  const [game] = await deps.db
    .select({ id: games.id, gmUserId: games.gmUserId })
    .from(games)
    .where(eq(games.id, gameId));
  if (!game) throw new AppError(404, 'NOT_FOUND');
  if (!(await canManageOffers(deps.db, game, userId))) throw new AppError(403, 'FORBIDDEN');
  // Не «оновлення гри» для гравців: `updated_at` лишається.
  await deps.db
    .update(games)
    .set({ venueOffersHidden: hidden, updatedAt: sql`${games.updatedAt}` })
    .where(eq(games.id, gameId));
  return { hidden };
}
