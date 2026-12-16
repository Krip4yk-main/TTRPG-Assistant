import { and, asc, eq, gte, inArray, isNull, lte, or } from 'drizzle-orm';
import {
  CLUB_EVENT_HORIZON_DAYS,
  CLUB_EVENT_TZ,
  clubEventCameSchema,
  clubEventCreateSchema,
  clubEventDates,
  clubEventPatchSchema,
  clubEventSignupSchema,
  clubEventTablePatchSchema,
  clubEventTableSchema,
  localDate,
  zonedToUtc,
  type ClubEventAttendanceDto,
  type ClubEventDayDto,
  type ClubEventDto,
  type ClubEventTableDto,
} from '@nri/shared';
import type { AppDeps } from '../app.js';
import type { Tx } from '../applications/applications.rules.js';
import type { Db } from '../db/client.js';
import {
  clubEventSignups,
  clubEventTables,
  clubEvents,
  clubGms,
  gameSystems,
  partners,
  partnerships,
  users,
} from '../db/schema/index.js';
import { AppError } from '../http/errors.js';
import {
  createNotification,
  emitNotificationsNew,
} from '../notifications/notifications.service.js';
import { findUserByHandle, ownedClub } from './clubs.service.js';
import { liveWhere } from './partners.service.js';

type DbLike = Db | Tx;
type EventRow = typeof clubEvents.$inferSelect;
type TableRow = typeof clubEventTables.$inferSelect;

const today = (now: Date) => localDate(now, CLUB_EVENT_TZ);
/** `YYYY-MM-DD` + `n` днів (календарно, без переходів часу). */
const addDays = (date: string, n: number): string => {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
/** Останній день горизонту: сьогодні + 27 (рівно 28 днів). */
const horizonEnd = (now: Date) => addDays(today(now), CLUB_EVENT_HORIZON_DAYS - 1);

/** Клуби з живою співпрацею «Ігротеки». */
export async function liveEventClubIds(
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
        liveWhere('open_events', today(now)),
        among ? inArray(partnerships.partnerId, among) : undefined,
      ),
    );
  return new Set(rows.map((r) => r.id));
}

const datesOf = (e: EventRow, from: string, to: string) => clubEventDates(e, from, to, e.skips);

/**
 * Клуби з живою співпрацею «Ігротеки» → останній день, до якого вона діє (`null` — без кінця):
 * дати після кінця співпраці не показуємо й на них не записуємо.
 */
async function liveEventClubLimits(db: DbLike, now: Date): Promise<Map<number, string | null>> {
  const rows = await db
    .select({ id: partnerships.partnerId, endsOn: partnerships.endsOn })
    .from(partnerships)
    .where(liveWhere('open_events', today(now)));
  const out = new Map<number, string | null>();
  for (const r of rows) {
    const prev = out.get(r.id);
    if (prev === undefined) out.set(r.id, r.endsOn);
    else if (prev !== null) out.set(r.id, r.endsOn === null || r.endsOn > prev ? r.endsOn : prev);
  }
  return out;
}

/**
 * Дати, на які можна записатися: сьогодні … горизонт (і не після кінця співпраці); сьогоднішня —
 * лише поки ігротека не скінчилась.
 */
function bookableDates(e: EventRow, now: Date, limit: string | null = null): string[] {
  const end = limit !== null && limit < horizonEnd(now) ? limit : horizonEnd(now);
  const t = today(now);
  return datesOf(e, t, end).filter(
    (d) => d !== t || eventStart(e, d).getTime() + e.durationMinutes * 60_000 > now.getTime(),
  );
}

/** Початок дати ігротеки (UTC). */
export function eventStart(e: Pick<EventRow, 'startTime'>, date: string): Date {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const [hh, mm] = e.startTime.split(':').map(Number) as [number, number];
  return zonedToUtc({ year: y, month: m, day: d, hour: hh, minute: mm }, CLUB_EVENT_TZ);
}

/** Столи ігротек з майстрами й назвами систем; лічильники — на дату (`date`), якщо задано. */
async function tablesOf(
  db: DbLike,
  eventIds: number[],
  date: string | null,
  viewerId: number | undefined,
): Promise<Map<number, ClubEventTableDto[]>> {
  const out = new Map<number, ClubEventTableDto[]>();
  if (eventIds.length === 0) return out;
  const rows = await db
    .select({
      t: clubEventTables,
      publicId: users.publicId,
      nickname: users.nickname,
      avatarUrl: users.avatarUrl,
      systemName: gameSystems.name,
    })
    .from(clubEventTables)
    .innerJoin(users, eq(users.id, clubEventTables.gmUserId))
    .leftJoin(gameSystems, eq(gameSystems.id, clubEventTables.systemId))
    .where(inArray(clubEventTables.eventId, eventIds))
    .orderBy(asc(clubEventTables.id));
  const signups =
    date && rows.length
      ? await db
          .select()
          .from(clubEventSignups)
          .where(
            and(
              inArray(
                clubEventSignups.tableId,
                rows.map((r) => r.t.id),
              ),
              eq(clubEventSignups.date, date),
            ),
          )
          .orderBy(asc(clubEventSignups.createdAt), asc(clubEventSignups.userId))
      : [];
  for (const r of rows) {
    const mineRows = signups.filter((s) => s.tableId === r.t.id);
    const queued = mineRows.filter((s) => s.status === 'queued');
    const my = viewerId === undefined ? undefined : mineRows.find((s) => s.userId === viewerId);
    const dto: ClubEventTableDto = {
      id: r.t.id,
      gm: { publicId: r.publicId, nickname: r.nickname, avatarUrl: r.avatarUrl },
      title: r.t.title,
      systemId: r.t.systemId,
      systemName: r.systemName,
      seats: r.t.seats,
      note: r.t.note,
      taken: mineRows.filter((s) => s.status === 'signed').length,
      queued: queued.length,
      ...(my ? { mine: my.status } : {}),
      ...(my?.status === 'queued'
        ? { queuePosition: queued.findIndex((s) => s.userId === viewerId) + 1 }
        : {}),
    };
    const list = out.get(r.t.eventId) ?? [];
    list.push(dto);
    out.set(r.t.eventId, list);
  }
  return out;
}

async function eventById(db: DbLike, id: number, lock = false): Promise<EventRow> {
  const q = db.select().from(clubEvents).where(eq(clubEvents.id, id));
  const [row] = lock ? await q.for('update') : await q;
  if (!row) throw new AppError(404, 'NOT_FOUND');
  return row;
}

/** Ігротека, якою керує власник (чужа — 404). */
async function ownedEvent(db: DbLike, id: number, ownerId: number, lock = false) {
  const event = await eventById(db, id, lock);
  await ownedClub(db, event.partnerId, ownerId);
  return event;
}

/** `GET /api/clubs/:id/events` (власник клубу). */
export async function listClubEvents(
  deps: Pick<AppDeps, 'db'>,
  ownerId: number,
  clubId: number,
  now: Date = new Date(),
): Promise<{ items: ClubEventDto[]; live: boolean }> {
  await ownedClub(deps.db, clubId, ownerId);
  const events = await deps.db
    .select()
    .from(clubEvents)
    .where(eq(clubEvents.partnerId, clubId))
    .orderBy(asc(clubEvents.startsOn), asc(clubEvents.id));
  const tables = await tablesOf(
    deps.db,
    events.map((e) => e.id),
    null,
    undefined,
  );
  const live = (await liveEventClubIds(deps.db, now, [clubId])).has(clubId);
  return {
    live,
    items: events.map((e) => ({
      id: e.id,
      clubId: e.partnerId,
      title: e.title,
      description: e.description,
      place: e.place,
      startTime: e.startTime,
      durationMinutes: e.durationMinutes,
      repeat: e.repeat,
      weekdays: e.weekdays,
      intervalWeeks: e.intervalWeeks,
      startsOn: e.startsOn,
      endsOn: e.endsOn,
      skips: e.skips,
      tables: tables.get(e.id) ?? [],
      upcoming: datesOf(e, today(now), horizonEnd(now)),
    })),
  };
}

/** `POST /api/clubs/:id/events` (власник). */
export async function createClubEvent(
  deps: Pick<AppDeps, 'db'>,
  ownerId: number,
  clubId: number,
  body: unknown,
  now: Date = new Date(),
) {
  const input = clubEventCreateSchema.parse(body ?? {});
  await ownedClub(deps.db, clubId, ownerId);
  await deps.db.insert(clubEvents).values({
    ...input,
    partnerId: clubId,
    weekdays: input.repeat === 'weekly' ? input.weekdays : [],
    endsOn: input.repeat === 'weekly' ? input.endsOn : null,
    skips: [],
  });
  return listClubEvents(deps, ownerId, clubId, now);
}

/** `PATCH /api/club-events/:id` (власник): поля правила, а також скасувати/повернути день. */
export async function patchClubEvent(
  deps: Pick<AppDeps, 'db' | 'env' | 'realtime'>,
  ownerId: number,
  eventId: number,
  body: unknown,
  now: Date = new Date(),
) {
  const { skip, unskip, ...patch } = clubEventPatchSchema.parse(body ?? {});
  const { clubId, notes } = await deps.db.transaction(
    async (tx) => {
      const event = await ownedEvent(tx, eventId, ownerId, true);
      const next = { ...event, ...patch };
      if (next.repeat === 'weekly' && next.weekdays.length === 0) {
        throw new AppError(400, 'VALIDATION', { field: 'weekdays', reason: 'required' });
      }
      if (next.endsOn && next.endsOn < next.startsOn) {
        throw new AppError(400, 'VALIDATION', { field: 'endsOn', reason: 'before_start' });
      }
      let skips = event.skips;
      if (skip && !skips.includes(skip)) skips = [...skips, skip].sort();
      if (unskip) skips = skips.filter((d) => d !== unskip);
      await tx
        .update(clubEvents)
        .set({ ...patch, skips })
        .where(eq(clubEvents.id, eventId));
      // Дати, яких після зміни немає (скасований день, інше правило), — записи на них знімаємо
      // з повідомленням людям.
      const updated = { ...next, skips };
      const t = today(now);
      const valid = new Set(datesOf(updated, t, horizonEnd(now)));
      const { rows, titles } = await futureRows(tx, eventId, t);
      const gone = rows.filter((r) => !valid.has(r.date));
      return { clubId: event.partnerId, notes: await cancelRows(deps, tx, updated, gone, titles) };
    },
    { isolationLevel: 'read committed' },
  );
  emitNotificationsNew(deps, notes);
  return listClubEvents(deps, ownerId, clubId, now);
}

/** `DELETE /api/club-events/:id` (власник): разом зі столами й записами. */
export async function deleteClubEvent(
  deps: Pick<AppDeps, 'db' | 'env' | 'realtime'>,
  ownerId: number,
  eventId: number,
  now: Date = new Date(),
) {
  const { clubId, notes } = await deps.db.transaction(
    async (tx) => {
      const event = await ownedEvent(tx, eventId, ownerId, true);
      const { rows, titles } = await futureRows(tx, eventId, today(now));
      const notes = await cancelRows(deps, tx, event, rows, titles);
      await tx.delete(clubEvents).where(eq(clubEvents.id, eventId));
      return { clubId: event.partnerId, notes };
    },
    { isolationLevel: 'read committed' },
  );
  emitNotificationsNew(deps, notes);
  return listClubEvents(deps, ownerId, clubId, now);
}

/** Майстер столу — підтверджений майстер клубу або сам власник. */
async function tableGmId(db: DbLike, clubId: number, ownerId: number, handle: string) {
  const user = await findUserByHandle(db, handle);
  if (!user) throw new AppError(400, 'VALIDATION', { field: 'gm', reason: 'user_not_found' });
  if (user.id === ownerId) return user.id;
  const [gm] = await db
    .select({ id: clubGms.userId })
    .from(clubGms)
    .where(
      and(
        eq(clubGms.partnerId, clubId),
        eq(clubGms.userId, user.id),
        eq(clubGms.status, 'accepted'),
      ),
    );
  if (!gm) throw new AppError(400, 'VALIDATION', { field: 'gm', reason: 'not_club_gm' });
  return user.id;
}

async function assertSystem(db: DbLike, systemId: number | null | undefined) {
  if (systemId == null) return;
  const [s] = await db
    .select({ id: gameSystems.id })
    .from(gameSystems)
    .where(eq(gameSystems.id, systemId));
  if (!s) throw new AppError(400, 'VALIDATION', { field: 'systemId', reason: 'unknown_system' });
}

/** `POST /api/club-events/:id/tables` (власник). */
export async function addEventTable(
  deps: Pick<AppDeps, 'db'>,
  ownerId: number,
  eventId: number,
  body: unknown,
  now: Date = new Date(),
) {
  const input = clubEventTableSchema.parse(body ?? {});
  const event = await ownedEvent(deps.db, eventId, ownerId);
  const gmUserId = await tableGmId(deps.db, event.partnerId, ownerId, input.gm);
  await assertSystem(deps.db, input.systemId);
  await deps.db.insert(clubEventTables).values({
    eventId,
    gmUserId,
    title: input.title,
    systemId: input.systemId,
    seats: input.seats,
    note: input.note,
  });
  return listClubEvents(deps, ownerId, event.partnerId, now);
}

async function ownedTable(db: DbLike, tableId: number, ownerId: number) {
  const [table] = await db.select().from(clubEventTables).where(eq(clubEventTables.id, tableId));
  if (!table) throw new AppError(404, 'NOT_FOUND');
  const event = await ownedEvent(db, table.eventId, ownerId);
  return { table, event };
}

/** `PATCH /api/club-event-tables/:id` (власник). Менше місць — зайві лишаються, нові йдуть у чергу. */
export async function patchEventTable(
  deps: Pick<AppDeps, 'db' | 'env' | 'realtime'>,
  ownerId: number,
  tableId: number,
  body: unknown,
  now: Date = new Date(),
) {
  const { gm, ...patch } = clubEventTablePatchSchema.parse(body ?? {});
  const { event } = await ownedTable(deps.db, tableId, ownerId);
  const gmUserId =
    gm === undefined ? undefined : await tableGmId(deps.db, event.partnerId, ownerId, gm);
  await assertSystem(deps.db, patch.systemId);
  const notes = await deps.db.transaction(
    async (tx) => {
      const table = await lockTable(tx, tableId);
      await tx
        .update(clubEventTables)
        .set({ ...patch, ...(gmUserId === undefined ? {} : { gmUserId }) })
        .where(eq(clubEventTables.id, tableId));
      if (patch.seats === undefined || patch.seats <= table.seats) return [];
      // Більше місць — черга на кожну майбутню дату просувається.
      const updated = { ...table, seats: patch.seats };
      const { rows } = await futureRows(tx, event.id, today(now), tableId);
      const out = [];
      for (const date of [...new Set(rows.map((r) => r.date))]) {
        for (;;) {
          const promoted = await promote(deps, tx, updated, date);
          if (promoted === null) break;
          out.push(...promoted);
        }
      }
      return out;
    },
    { isolationLevel: 'read committed' },
  );
  emitNotificationsNew(deps, notes);
  return listClubEvents(deps, ownerId, event.partnerId, now);
}

/** `DELETE /api/club-event-tables/:id` (власник). */
export async function deleteEventTable(
  deps: Pick<AppDeps, 'db' | 'env' | 'realtime'>,
  ownerId: number,
  tableId: number,
  now: Date = new Date(),
) {
  const { clubId, notes } = await deps.db.transaction(
    async (tx) => {
      const { event } = await ownedTable(tx, tableId, ownerId);
      const { rows, titles } = await futureRows(tx, event.id, today(now), tableId);
      const notes = await cancelRows(deps, tx, event, rows, titles);
      await tx.delete(clubEventTables).where(eq(clubEventTables.id, tableId));
      return { clubId: event.partnerId, notes };
    },
    { isolationLevel: 'read committed' },
  );
  emitNotificationsNew(deps, notes);
  return listClubEvents(deps, ownerId, clubId, now);
}

/** Ігротеки клубів із живою співпрацею (з клубом). */
async function liveEvents(db: DbLike, now: Date, eventId?: number) {
  const limits = await liveEventClubLimits(db, now);
  if (limits.size === 0) return [];
  const t = today(now);
  // Лише ті, що можуть мати дати в горизонті (минулі разові й завершені — ні).
  const rows = await db
    .select({
      e: clubEvents,
      clubName: partners.name,
      clubCity: partners.city,
      clubContacts: partners.contacts,
    })
    .from(clubEvents)
    .innerJoin(partners, eq(partners.id, clubEvents.partnerId))
    .where(
      and(
        inArray(clubEvents.partnerId, [...limits.keys()]),
        eventId === undefined ? undefined : eq(clubEvents.id, eventId),
        lte(clubEvents.startsOn, horizonEnd(now)),
        or(isNull(clubEvents.endsOn), gte(clubEvents.endsOn, t)),
        or(eq(clubEvents.repeat, 'weekly'), gte(clubEvents.startsOn, t)),
      ),
    )
    .orderBy(asc(clubEvents.startTime), asc(clubEvents.id));
  return rows.map((r) => ({ ...r, limit: limits.get(r.e.partnerId) ?? null }));
}

const toDay = (
  r: { e: EventRow; clubName: string; clubCity: string | null; clubContacts?: string },
  date: string,
  tables: ClubEventTableDto[],
): ClubEventDayDto => ({
  eventId: r.e.id,
  date,
  title: r.e.title,
  description: r.e.description,
  place: r.e.place,
  startTime: r.e.startTime,
  durationMinutes: r.e.durationMinutes,
  club: {
    id: r.e.partnerId,
    name: r.clubName,
    city: r.clubCity,
    ...(r.clubContacts ? { contacts: r.clubContacts } : {}),
  },
  tables,
});

/**
 * `GET /api/events` (публічно): дати ігротек на 28 днів наперед, від найближчої. Лічильники
 * місць — у сторінці дня (тут — без записів, щоб розклад був легким і однаковим для всіх).
 */
export async function publicSchedule(
  deps: Pick<AppDeps, 'db'>,
  now: Date = new Date(),
): Promise<{ items: ClubEventDayDto[] }> {
  const rows = await liveEvents(deps.db, now);
  const tables = await tablesOf(
    deps.db,
    rows.map((r) => r.e.id),
    null,
    undefined,
  );
  const items = rows.flatMap((r) =>
    bookableDates(r.e, now, r.limit).map((d) => toDay(r, d, tables.get(r.e.id) ?? [])),
  );
  items.sort((a, b) => (a.date + a.startTime).localeCompare(b.date + b.startTime));
  return { items };
}

/** Перевіряє, що `date` — дата ігротеки, на яку можна записатися (сьогодні … +27 днів). */
function assertDate(e: EventRow, date: string, now: Date, limit: string | null): void {
  if (!bookableDates(e, now, limit).includes(date)) {
    throw new AppError(404, 'NOT_FOUND');
  }
}

/** `GET /api/events/:id/:date`: день ігротеки зі столами, місцями й моїм записом. */
export async function eventDay(
  deps: Pick<AppDeps, 'db'>,
  viewerId: number | undefined,
  eventId: number,
  date: string,
  now: Date = new Date(),
): Promise<ClubEventDayDto> {
  const [row] = await liveEvents(deps.db, now, eventId);
  if (!row) throw new AppError(404, 'NOT_FOUND');
  assertDate(row.e, date, now, row.limit);
  const tables = await tablesOf(deps.db, [eventId], date, viewerId);
  return toDay(row, date, tables.get(eventId) ?? []);
}

/**
 * Лок ігротеки, а потім столу (той самий порядок усюди — без взаємних блокувань): два записи
 * на останнє місце чи на два столи того самого дня не пройдуть обидва.
 */
async function lockTable(tx: Tx, tableId: number): Promise<TableRow> {
  const [plain] = await tx
    .select({ eventId: clubEventTables.eventId })
    .from(clubEventTables)
    .where(eq(clubEventTables.id, tableId));
  if (!plain) throw new AppError(404, 'NOT_FOUND');
  await tx
    .select({ id: clubEvents.id })
    .from(clubEvents)
    .where(eq(clubEvents.id, plain.eventId))
    .for('update');
  const [table] = await tx
    .select()
    .from(clubEventTables)
    .where(eq(clubEventTables.id, tableId))
    .for('update');
  if (!table) throw new AppError(404, 'NOT_FOUND');
  return table;
}

/**
 * Скасовує майбутні записи `rows` (власник скасував день, стіл чи ігротеку): кожному — одне
 * сповіщення на дату, записи видаляються.
 */
async function cancelRows(
  deps: Pick<AppDeps, 'env'>,
  tx: Tx,
  event: EventRow,
  rows: { tableId: number; date: string; userId: number }[],
  titles: Map<number, string>,
) {
  const notes = [];
  const seen = new Set<string>();
  for (const r of rows) {
    await tx
      .delete(clubEventSignups)
      .where(
        and(
          eq(clubEventSignups.tableId, r.tableId),
          eq(clubEventSignups.date, r.date),
          eq(clubEventSignups.userId, r.userId),
        ),
      );
    const key = `${r.userId}:${r.date}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const note = await createNotification(deps, tx, {
      userId: r.userId,
      type: 'event.cancelled',
      category: 'games',
      params: {
        gameTitle: titles.get(r.tableId) ?? '',
        partnerName: event.title,
        startsAt: eventStart(event, r.date).toISOString(),
      },
      entityType: null,
      entityId: null,
    });
    if (note) notes.push(note);
  }
  return notes;
}

/** Майбутні записи на столи ігротеки (з `from`), за потреби — лише одного столу. */
async function futureRows(tx: Tx, eventId: number, from: string, tableId?: number) {
  const tables = await tx
    .select({ id: clubEventTables.id, title: clubEventTables.title })
    .from(clubEventTables)
    .where(
      and(
        eq(clubEventTables.eventId, eventId),
        tableId === undefined ? undefined : eq(clubEventTables.id, tableId),
      ),
    );
  if (tables.length === 0) return { rows: [], titles: new Map<number, string>() };
  const rows = await tx
    .select({
      tableId: clubEventSignups.tableId,
      date: clubEventSignups.date,
      userId: clubEventSignups.userId,
    })
    .from(clubEventSignups)
    .where(
      and(
        inArray(
          clubEventSignups.tableId,
          tables.map((t) => t.id),
        ),
        gte(clubEventSignups.date, from),
      ),
    );
  return { rows, titles: new Map(tables.map((t) => [t.id, t.title])) };
}

/**
 * `POST /api/club-event-tables/:id/signups` {date}: записатися на стіл. Є місце — «записаний»,
 * немає — черга. Один запис на ігротеку в день; майстер свого столу записатись не може.
 */
export async function signUp(
  deps: Pick<AppDeps, 'db'>,
  userId: number,
  tableId: number,
  body: unknown,
  now: Date = new Date(),
): Promise<ClubEventDayDto> {
  const { date, phone } = clubEventSignupSchema.parse(body ?? {});
  const eventId = await deps.db.transaction(
    async (tx) => {
      const table = await lockTable(tx, tableId);
      const [row] = await liveEvents(tx, now, table.eventId);
      if (!row) throw new AppError(404, 'NOT_FOUND');
      assertDate(row.e, date, now, row.limit);
      if (table.gmUserId === userId) {
        throw new AppError(400, 'VALIDATION', { reason: 'own_table' });
      }
      const siblings = await tx
        .select({ id: clubEventTables.id })
        .from(clubEventTables)
        .where(eq(clubEventTables.eventId, table.eventId));
      const [already] = await tx
        .select()
        .from(clubEventSignups)
        .where(
          and(
            inArray(
              clubEventSignups.tableId,
              siblings.map((s) => s.id),
            ),
            eq(clubEventSignups.date, date),
            eq(clubEventSignups.userId, userId),
          ),
        );
      if (already) {
        if (already.tableId === tableId) {
          // Повторний запис на той самий стіл — лише новий телефон.
          await tx
            .update(clubEventSignups)
            .set({ phone })
            .where(
              and(
                eq(clubEventSignups.tableId, tableId),
                eq(clubEventSignups.date, date),
                eq(clubEventSignups.userId, userId),
              ),
            );
          return table.eventId;
        }
        throw new AppError(400, 'VALIDATION', { reason: 'already_signed' });
      }
      const taken = await tx
        .select({ status: clubEventSignups.status })
        .from(clubEventSignups)
        .where(and(eq(clubEventSignups.tableId, tableId), eq(clubEventSignups.date, date)));
      const signed = taken.filter((s) => s.status === 'signed').length;
      // Хтось уже в черзі — новий стає за ним, навіть якщо місце щойно з'явилось.
      const free = signed < table.seats && !taken.some((s) => s.status === 'queued');
      await tx.insert(clubEventSignups).values({
        tableId,
        date,
        userId,
        status: free ? 'signed' : 'queued',
        phone,
        createdAt: now,
      });
      return table.eventId;
    },
    { isolationLevel: 'read committed' },
  );
  return eventDay(deps, userId, eventId, date, now);
}

/**
 * `DELETE /api/club-event-tables/:id/signups/:date`: скасувати запис. Звільнилось місце —
 * перший у черзі стає записаним і отримує сповіщення.
 */
export async function cancelSignup(
  deps: Pick<AppDeps, 'db' | 'env' | 'realtime'>,
  userId: number,
  tableId: number,
  date: string,
  now: Date = new Date(),
): Promise<ClubEventDayDto> {
  const { eventId, notes } = await deps.db.transaction(
    async (tx) => {
      const table = await lockTable(tx, tableId);
      const [row] = await liveEvents(tx, now, table.eventId);
      // Скасувати можна лише майбутній запис (минулий — історія, черги там уже немає).
      if (!row) throw new AppError(404, 'NOT_FOUND');
      assertDate(row.e, date, now, row.limit);
      const where = and(
        eq(clubEventSignups.tableId, tableId),
        eq(clubEventSignups.date, date),
        eq(clubEventSignups.userId, userId),
      );
      const [mine] = await tx.select().from(clubEventSignups).where(where);
      if (!mine) return { eventId: table.eventId, notes: [] };
      await tx.delete(clubEventSignups).where(where);
      if (mine.status !== 'signed') return { eventId: table.eventId, notes: [] };
      return { eventId: table.eventId, notes: (await promote(deps, tx, table, date)) ?? [] };
    },
    { isolationLevel: 'read committed' },
  );
  emitNotificationsNew(deps, notes);
  return eventDay(deps, userId, eventId, date, now);
}

/**
 * Перший у черзі займає звільнене місце (якщо воно справді є) і отримує сповіщення; `null` —
 * нікого не просунули (немає місця чи черги).
 */
async function promote(deps: Pick<AppDeps, 'env'>, tx: Tx, table: TableRow, date: string) {
  const signed = await tx
    .select({ userId: clubEventSignups.userId })
    .from(clubEventSignups)
    .where(
      and(
        eq(clubEventSignups.tableId, table.id),
        eq(clubEventSignups.date, date),
        eq(clubEventSignups.status, 'signed'),
      ),
    );
  if (signed.length >= table.seats) return null;
  const [next] = await tx
    .select()
    .from(clubEventSignups)
    .where(
      and(
        eq(clubEventSignups.tableId, table.id),
        eq(clubEventSignups.date, date),
        eq(clubEventSignups.status, 'queued'),
      ),
    )
    .orderBy(asc(clubEventSignups.createdAt), asc(clubEventSignups.userId))
    .limit(1);
  if (!next) return null;
  await tx
    .update(clubEventSignups)
    .set({ status: 'signed' })
    .where(
      and(
        eq(clubEventSignups.tableId, table.id),
        eq(clubEventSignups.date, date),
        eq(clubEventSignups.userId, next.userId),
      ),
    );
  const event = await eventById(tx, table.eventId);
  const note = await createNotification(deps, tx, {
    userId: next.userId,
    type: 'event.promoted',
    category: 'games',
    params: {
      gameTitle: table.title,
      partnerName: event.title,
      startsAt: eventStart(event, date).toISOString(),
    },
    entityType: null,
    entityId: null,
  });
  return note ? [note] : [];
}

/** `GET /api/club-events/:id/days/:date` (власник): хто записаний і в черзі на кожен стіл. */
export async function eventAttendance(
  deps: Pick<AppDeps, 'db'>,
  ownerId: number,
  eventId: number,
  date: string,
): Promise<ClubEventAttendanceDto> {
  await ownedEvent(deps.db, eventId, ownerId);
  const tables = await deps.db
    .select()
    .from(clubEventTables)
    .where(eq(clubEventTables.eventId, eventId))
    .orderBy(asc(clubEventTables.id));
  const people = tables.length
    ? await deps.db
        .select({
          tableId: clubEventSignups.tableId,
          status: clubEventSignups.status,
          came: clubEventSignups.came,
          phone: clubEventSignups.phone,
          publicId: users.publicId,
          nickname: users.nickname,
          avatarUrl: users.avatarUrl,
        })
        .from(clubEventSignups)
        .innerJoin(users, eq(users.id, clubEventSignups.userId))
        .where(
          and(
            inArray(
              clubEventSignups.tableId,
              tables.map((t) => t.id),
            ),
            eq(clubEventSignups.date, date),
          ),
        )
        .orderBy(asc(clubEventSignups.createdAt), asc(clubEventSignups.userId))
    : [];
  return {
    date,
    tables: tables.map((t) => ({
      id: t.id,
      title: t.title,
      seats: t.seats,
      people: people
        .filter((p) => p.tableId === t.id)
        .map((p) => ({
          person: { publicId: p.publicId, nickname: p.nickname, avatarUrl: p.avatarUrl },
          status: p.status,
          came: p.came,
          phone: p.phone,
        })),
    })),
  };
}

/** `PUT /api/club-events/:id/days/:date/came` (власник): позначка «прийшов» — лише для себе. */
export async function markCame(
  deps: Pick<AppDeps, 'db'>,
  ownerId: number,
  eventId: number,
  date: string,
  body: unknown,
): Promise<ClubEventAttendanceDto> {
  const { publicId, came } = clubEventCameSchema.parse(body ?? {});
  await ownedEvent(deps.db, eventId, ownerId);
  const [user] = await deps.db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.publicId, publicId));
  if (user) {
    const tables = await deps.db
      .select({ id: clubEventTables.id })
      .from(clubEventTables)
      .where(eq(clubEventTables.eventId, eventId));
    if (tables.length) {
      await deps.db
        .update(clubEventSignups)
        .set({ came })
        .where(
          and(
            inArray(
              clubEventSignups.tableId,
              tables.map((t) => t.id),
            ),
            eq(clubEventSignups.date, date),
            eq(clubEventSignups.userId, user.id),
          ),
        );
    }
  }
  return eventAttendance(deps, ownerId, eventId, date);
}
