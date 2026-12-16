import { and, asc, count, eq, gte, inArray } from 'drizzle-orm';
import {
  CONVENTION_DAYS_MAX,
  CONVENTION_ROOMS_MAX,
  CONVENTION_SLOTS_MAX,
  conventionCreateSchema,
  conventionPatchSchema,
  conventionRoomSchema,
  conventionSlotPatchSchema,
  conventionSlotSchema,
  localDate,
  zonedToUtc,
  type ConventionDto,
  type ConventionSheetsDto,
  type ConventionSlotDto,
  type OwnerConventionsDto,
} from '@nri/shared';
import type { AppDeps } from '../app.js';
import type { Tx } from '../applications/applications.rules.js';
import type { Db } from '../db/client.js';
import {
  conventionRooms,
  conventionSignups,
  conventionSlots,
  conventions,
  partners,
  partnerships,
  users,
} from '../db/schema/index.js';
import { AppError } from '../http/errors.js';
import {
  createNotification,
  emitNotificationsNew,
} from '../notifications/notifications.service.js';
import { findUserByHandle, ownedClub, partnerRole } from './clubs.service.js';
import { liveWhere, PARTNERS_TZ } from './partners.service.js';

type DbLike = Db | Tx;
type ConventionRow = typeof conventions.$inferSelect;
type SlotRow = typeof conventionSlots.$inferSelect;
type NotifyDeps = Pick<AppDeps, 'db' | 'env' | 'realtime'>;

const today = (now: Date) => localDate(now, PARTNERS_TZ);
const addDays = (date: string, n: number): string => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const invalid = (reason: string, field?: string): AppError =>
  new AppError(400, 'VALIDATION', { reason, ...(field ? { field } : {}) });

/** Початок слоту (UTC): день і час — за Києвом. */
export function slotStart(s: Pick<SlotRow, 'day' | 'startTime'>): Date {
  const [y, m, d] = s.day.split('-').map(Number) as [number, number, number];
  const [hh, mm] = s.startTime.split(':').map(Number) as [number, number];
  return zonedToUtc({ year: y, month: m, day: d, hour: hh, minute: mm }, PARTNERS_TZ);
}

/** Слоти одного дня перетинаються в часі (кінець одного = початок іншого — не перетин). */
const overlaps = (a: Pick<SlotRow, 'day' | 'startTime' | 'endTime'>, b: typeof a) =>
  a.day === b.day && a.startTime < b.endTime && b.startTime < a.endTime;

async function isLive(db: DbLike, partnerId: number, now: Date): Promise<boolean> {
  const [r] = await db
    .select({ id: partnerships.id })
    .from(partnerships)
    .where(and(eq(partnerships.partnerId, partnerId), liveWhere('convention', today(now))))
    .limit(1);
  return !!r;
}

async function conventionById(db: DbLike, id: number, lock = false): Promise<ConventionRow> {
  const q = db.select().from(conventions).where(eq(conventions.id, id));
  const [c] = lock ? await q.for('update') : await q;
  if (!c) throw new AppError(404, 'NOT_FOUND');
  return c;
}

/** Конвент організатора (власника партнера); чужий — 404. */
async function ownedConvention(db: DbLike, id: number, userId: number, lock = false) {
  const c = await conventionById(db, id, lock);
  await ownedClub(db, c.partnerId, userId);
  return c;
}

/** Запис відкритий: дедлайн не минув (якщо є). Початок слоту перевіряється окремо. */
const signupOpen = (c: ConventionRow, now: Date) =>
  (c.signupUntil === null || c.signupUntil.getTime() > now.getTime()) && c.endsOn >= today(now);

/** `GET /api/clubs/:id/conventions` (власник партнера). */
export async function listOwnerConventions(
  deps: Pick<AppDeps, 'db'>,
  userId: number,
  partnerId: number,
  now: Date = new Date(),
): Promise<OwnerConventionsDto> {
  await ownedClub(deps.db, partnerId, userId);
  const rows = await deps.db
    .select()
    .from(conventions)
    .where(eq(conventions.partnerId, partnerId))
    .orderBy(asc(conventions.startsOn), asc(conventions.id));
  return {
    live: await isLive(deps.db, partnerId, now),
    items: rows.map((c) => ({ id: c.id, title: c.title, startsOn: c.startsOn, endsOn: c.endsOn })),
  };
}

/** `POST /api/clubs/:id/conventions` (власник, лише поки «Конвент» діє). */
export async function createConvention(
  deps: Pick<AppDeps, 'db'>,
  userId: number,
  partnerId: number,
  body: unknown,
  now: Date = new Date(),
): Promise<ConventionDto> {
  const input = conventionCreateSchema.parse(body ?? {});
  await ownedClub(deps.db, partnerId, userId);
  const ends = await deps.db
    .select({ endsOn: partnerships.endsOn })
    .from(partnerships)
    .where(and(eq(partnerships.partnerId, partnerId), liveWhere('convention', today(now))));
  if (ends.length === 0) throw invalid('convention_not_live');
  // Конвент не довший за співпрацю: інакше записані побачать «не знайдено» посеред заходу.
  const limit = ends.some((e) => e.endsOn === null)
    ? null
    : ends
        .map((e) => e.endsOn!)
        .sort()
        .at(-1)!;
  if (input.startsOn < today(now)) throw invalid('date_past', 'startsOn');
  if (
    input.endsOn < input.startsOn ||
    input.endsOn > addDays(input.startsOn, CONVENTION_DAYS_MAX - 1)
  )
    throw invalid('bad_range', 'endsOn');
  if (limit !== null && input.endsOn > limit) throw invalid('after_partnership', 'endsOn');
  const [res] = await deps.db
    .insert(conventions)
    .values({
      ...input,
      partnerId,
      signupUntil: input.signupUntil ? new Date(input.signupUntil) : null,
    })
    .$returningId();
  return getConvention(deps, userId, res!.id, now);
}

/** `PATCH /api/conventions/:id` (організатор). */
export async function patchConvention(
  deps: Pick<AppDeps, 'db'>,
  userId: number,
  id: number,
  body: unknown,
  now: Date = new Date(),
): Promise<ConventionDto> {
  const input = conventionPatchSchema.parse(body ?? {});
  await ownedConvention(deps.db, id, userId);
  const { signupUntil, ...rest } = input;
  await deps.db
    .update(conventions)
    .set({
      ...rest,
      ...(signupUntil !== undefined
        ? { signupUntil: signupUntil ? new Date(signupUntil) : null }
        : {}),
    })
    .where(eq(conventions.id, id));
  return getConvention(deps, userId, id, now);
}

/**
 * Знімає записи на слоти `slotIds` (скасовано слот чи конвент): кожному — одне сповіщення на
 * слот, що ще не почався.
 */
async function cancelSlots(
  deps: Pick<AppDeps, 'env'>,
  tx: Tx,
  c: ConventionRow,
  slotIds: number[],
  now: Date,
) {
  if (slotIds.length === 0) return [];
  const slots = await tx.select().from(conventionSlots).where(inArray(conventionSlots.id, slotIds));
  const rows = await tx
    .select()
    .from(conventionSignups)
    .where(inArray(conventionSignups.slotId, slotIds));
  const byId = new Map(slots.map((s) => [s.id, s]));
  const notes = [];
  for (const r of rows) {
    const s = byId.get(r.slotId)!;
    if (slotStart(s).getTime() <= now.getTime()) continue;
    const note = await createNotification(deps, tx, {
      userId: r.userId,
      type: 'convention.cancelled',
      category: 'games',
      params: {
        gameTitle: s.title,
        partnerName: c.title,
        startsAt: slotStart(s).toISOString(),
        conventionId: c.id,
      },
      entityType: null,
      entityId: null,
    });
    if (note) notes.push(note);
  }
  await tx.delete(conventionSignups).where(inArray(conventionSignups.slotId, slotIds));
  return notes;
}

/** `DELETE /api/conventions/:id` (організатор): записані на майбутні слоти отримують сповіщення. */
export async function deleteConvention(
  deps: NotifyDeps,
  userId: number,
  id: number,
  now: Date = new Date(),
): Promise<void> {
  const notes = await deps.db.transaction(
    async (tx) => {
      const c = await ownedConvention(tx, id, userId, true);
      const slots = await tx
        .select({ id: conventionSlots.id })
        .from(conventionSlots)
        .where(eq(conventionSlots.conventionId, id));
      const out = await cancelSlots(
        deps,
        tx,
        c,
        slots.map((s) => s.id),
        now,
      );
      await tx.delete(conventions).where(eq(conventions.id, id));
      return out;
    },
    { isolationLevel: 'read committed' },
  );
  emitNotificationsNew(deps, notes);
}

/** `POST /api/conventions/:id/rooms` (організатор). */
export async function addRoom(
  deps: Pick<AppDeps, 'db'>,
  userId: number,
  id: number,
  body: unknown,
  now: Date = new Date(),
): Promise<ConventionDto> {
  const { name } = conventionRoomSchema.parse(body ?? {});
  await deps.db.transaction(
    async (tx) => {
      await ownedConvention(tx, id, userId, true);
      const [n] = await tx
        .select({ n: count() })
        .from(conventionRooms)
        .where(eq(conventionRooms.conventionId, id));
      if ((n?.n ?? 0) >= CONVENTION_ROOMS_MAX) throw invalid('too_many');
      await tx.insert(conventionRooms).values({ conventionId: id, name });
    },
    { isolationLevel: 'read committed' },
  );
  return getConvention(deps, userId, id, now);
}

/** `DELETE /api/convention-rooms/:id` (організатор): лише порожній зал (без слотів). */
export async function deleteRoom(
  deps: Pick<AppDeps, 'db'>,
  userId: number,
  roomId: number,
  now: Date = new Date(),
): Promise<ConventionDto> {
  const conventionId = await deps.db.transaction(
    async (tx) => {
      const [room] = await tx.select().from(conventionRooms).where(eq(conventionRooms.id, roomId));
      if (!room) throw new AppError(404, 'NOT_FOUND');
      // Блокування конвенту: паралельний новий слот у цьому залі не зникне разом із ним.
      await ownedConvention(tx, room.conventionId, userId, true);
      const [used] = await tx
        .select({ id: conventionSlots.id })
        .from(conventionSlots)
        .where(eq(conventionSlots.roomId, roomId))
        .limit(1);
      if (used) throw invalid('room_not_empty');
      await tx.delete(conventionRooms).where(eq(conventionRooms.id, roomId));
      return room.conventionId;
    },
    { isolationLevel: 'read committed' },
  );
  return getConvention(deps, userId, conventionId, now);
}

/** `POST /api/conventions/:id/slots` (організатор): день у межах конвенту, зал цього конвенту. */
export async function addSlot(
  deps: Pick<AppDeps, 'db'>,
  userId: number,
  id: number,
  body: unknown,
  now: Date = new Date(),
): Promise<ConventionDto> {
  const input = conventionSlotSchema.parse(body ?? {});
  if (input.endTime <= input.startTime) throw invalid('bad_time', 'endTime');
  await deps.db.transaction(
    async (tx) => {
      const c = await ownedConvention(tx, id, userId, true);
      if (input.day < c.startsOn || input.day > c.endsOn) throw invalid('bad_day', 'day');
      const [room] = await tx
        .select()
        .from(conventionRooms)
        .where(and(eq(conventionRooms.id, input.roomId), eq(conventionRooms.conventionId, id)));
      if (!room) throw invalid('bad_room', 'roomId');
      const [n] = await tx
        .select({ n: count() })
        .from(conventionSlots)
        .where(eq(conventionSlots.conventionId, id));
      if ((n?.n ?? 0) >= CONVENTION_SLOTS_MAX) throw invalid('too_many');
      let gmUserId: number | null = null;
      if (input.gm) {
        const gm = await findUserByHandle(tx, input.gm);
        if (!gm) throw invalid('user_not_found', 'gm');
        gmUserId = gm.id;
      }
      await tx.insert(conventionSlots).values({
        conventionId: id,
        roomId: input.roomId,
        day: input.day,
        startTime: input.startTime,
        endTime: input.endTime,
        title: input.title,
        gmUserId,
        seats: input.seats,
        note: input.note,
      });
    },
    { isolationLevel: 'read committed' },
  );
  return getConvention(deps, userId, id, now);
}

/** Блокує конвент слоту (усі зміни записів одного конвенту — по черзі) і повертає слот. */
async function lockSlot(tx: Tx, slotId: number) {
  const [plain] = await tx
    .select({ conventionId: conventionSlots.conventionId })
    .from(conventionSlots)
    .where(eq(conventionSlots.id, slotId));
  if (!plain) throw new AppError(404, 'NOT_FOUND');
  const c = await conventionById(tx, plain.conventionId, true);
  const [slot] = await tx.select().from(conventionSlots).where(eq(conventionSlots.id, slotId));
  if (!slot) throw new AppError(404, 'NOT_FOUND');
  return { c, slot };
}

/** Перші в черзі займають вільні місця й отримують сповіщення. */
async function promote(deps: Pick<AppDeps, 'env'>, tx: Tx, c: ConventionRow, slot: SlotRow) {
  const rows = await tx
    .select()
    .from(conventionSignups)
    .where(eq(conventionSignups.slotId, slot.id))
    .orderBy(asc(conventionSignups.createdAt), asc(conventionSignups.id));
  let free = slot.seats - rows.filter((r) => r.status === 'signed').length;
  const notes = [];
  for (const r of rows) {
    if (free <= 0) break;
    if (r.status !== 'queued') continue;
    await tx
      .update(conventionSignups)
      .set({ status: 'signed' })
      .where(eq(conventionSignups.id, r.id));
    free -= 1;
    const note = await createNotification(deps, tx, {
      userId: r.userId,
      type: 'convention.promoted',
      category: 'games',
      params: {
        gameTitle: slot.title,
        partnerName: c.title,
        startsAt: slotStart(slot).toISOString(),
        conventionId: c.id,
      },
      entityType: null,
      entityId: null,
    });
    if (note) notes.push(note);
  }
  return notes;
}

/** `PATCH /api/convention-slots/:id` (організатор): назва, примітка, місця (більше — з черги). */
export async function patchSlot(
  deps: NotifyDeps,
  userId: number,
  slotId: number,
  body: unknown,
  now: Date = new Date(),
): Promise<ConventionDto> {
  const input = conventionSlotPatchSchema.parse(body ?? {});
  const { id, notes } = await deps.db.transaction(
    async (tx) => {
      const { c, slot } = await lockSlot(tx, slotId);
      await ownedClub(tx, c.partnerId, userId);
      if (input.seats !== undefined) {
        const [n] = await tx
          .select({ n: count() })
          .from(conventionSignups)
          .where(and(eq(conventionSignups.slotId, slotId), eq(conventionSignups.status, 'signed')));
        if (input.seats < (n?.n ?? 0)) throw invalid('seats_below_signed', 'seats');
      }
      await tx.update(conventionSlots).set(input).where(eq(conventionSlots.id, slotId));
      const updated = { ...slot, ...input };
      const out =
        input.seats !== undefined && input.seats > slot.seats
          ? await promote(deps, tx, c, updated)
          : [];
      return { id: c.id, notes: out };
    },
    { isolationLevel: 'read committed' },
  );
  emitNotificationsNew(deps, notes);
  return getConvention(deps, userId, id, now);
}

/** `DELETE /api/convention-slots/:id` (організатор): записані отримують сповіщення. */
export async function deleteSlot(
  deps: NotifyDeps,
  userId: number,
  slotId: number,
  now: Date = new Date(),
): Promise<ConventionDto> {
  const { id, notes } = await deps.db.transaction(
    async (tx) => {
      const { c } = await lockSlot(tx, slotId);
      await ownedClub(tx, c.partnerId, userId);
      const out = await cancelSlots(deps, tx, c, [slotId], now);
      await tx.delete(conventionSlots).where(eq(conventionSlots.id, slotId));
      return { id: c.id, notes: out };
    },
    { isolationLevel: 'read committed' },
  );
  emitNotificationsNew(deps, notes);
  return getConvention(deps, userId, id, now);
}

/**
 * `POST /api/convention-slots/:id/signups`: записатися. Є місце й немає черги — «записаний»,
 * інакше черга. Не можна: після дедлайну чи початку слоту, на свій слот майстра, на слот, що
 * перетинається з іншим записом цього конвенту, понад ліміт записів організатора.
 */
export async function signUpSlot(
  deps: Pick<AppDeps, 'db'>,
  userId: number,
  slotId: number,
  now: Date = new Date(),
): Promise<ConventionDto> {
  const id = await deps.db.transaction(
    async (tx) => {
      const { c, slot } = await lockSlot(tx, slotId);
      if (!(await isLive(tx, c.partnerId, now))) throw new AppError(404, 'NOT_FOUND');
      if (!signupOpen(c, now) || slotStart(slot).getTime() <= now.getTime())
        throw invalid('signup_closed');
      if (slot.gmUserId === userId) throw invalid('own_slot');
      const mine = await tx
        .select({ s: conventionSlots, status: conventionSignups.status })
        .from(conventionSignups)
        .innerJoin(conventionSlots, eq(conventionSlots.id, conventionSignups.slotId))
        .where(and(eq(conventionSignups.conventionId, c.id), eq(conventionSignups.userId, userId)));
      if (mine.some((m) => m.s.id === slotId)) return c.id;
      if (mine.some((m) => overlaps(m.s, slot))) throw invalid('overlap');
      if (c.maxSignups !== null && mine.length >= c.maxSignups) throw invalid('limit');
      const taken = await tx
        .select({ status: conventionSignups.status })
        .from(conventionSignups)
        .where(eq(conventionSignups.slotId, slotId));
      const signed = taken.filter((t) => t.status === 'signed').length;
      const free = signed < slot.seats && !taken.some((t) => t.status === 'queued');
      await tx.insert(conventionSignups).values({
        slotId,
        conventionId: c.id,
        userId,
        status: free ? 'signed' : 'queued',
        createdAt: now,
      });
      return c.id;
    },
    { isolationLevel: 'read committed' },
  );
  return getConvention(deps, userId, id, now);
}

/** `DELETE /api/convention-slots/:id/signups`: скасувати (до початку слоту); місце — черзі. */
export async function cancelSlotSignup(
  deps: NotifyDeps,
  userId: number,
  slotId: number,
  now: Date = new Date(),
): Promise<ConventionDto> {
  const { id, notes } = await deps.db.transaction(
    async (tx) => {
      const { c, slot } = await lockSlot(tx, slotId);
      if (slotStart(slot).getTime() <= now.getTime()) throw invalid('signup_closed');
      const where = and(eq(conventionSignups.slotId, slotId), eq(conventionSignups.userId, userId));
      const [row] = await tx.select().from(conventionSignups).where(where);
      if (!row) return { id: c.id, notes: [] };
      await tx.delete(conventionSignups).where(where);
      return { id: c.id, notes: row.status === 'signed' ? await promote(deps, tx, c, slot) : [] };
    },
    { isolationLevel: 'read committed' },
  );
  emitNotificationsNew(deps, notes);
  return getConvention(deps, userId, id, now);
}

type Person = { publicId: string; nickname: string | null };

async function peopleOf(db: DbLike, ids: number[]): Promise<Map<number, Person>> {
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({ id: users.id, publicId: users.publicId, nickname: users.nickname })
    .from(users)
    .where(inArray(users.id, ids));
  return new Map(rows.map((r) => [r.id, { publicId: r.publicId, nickname: r.nickname }]));
}

/**
 * `GET /api/conventions/:id`: розклад із лічильниками й записом того, хто дивиться. Видно,
 * поки діє «Конвент» (організатору — завжди).
 */
export async function getConvention(
  deps: Pick<AppDeps, 'db'>,
  viewerId: number | undefined,
  id: number,
  now: Date = new Date(),
): Promise<ConventionDto> {
  const c = await conventionById(deps.db, id);
  const [p] = await deps.db.select().from(partners).where(eq(partners.id, c.partnerId));
  const manage =
    viewerId !== undefined && (await partnerRole(deps.db, c.partnerId, viewerId)) !== null;
  if (!manage && !(await isLive(deps.db, c.partnerId, now))) throw new AppError(404, 'NOT_FOUND');
  const rooms = await deps.db
    .select()
    .from(conventionRooms)
    .where(eq(conventionRooms.conventionId, id))
    .orderBy(asc(conventionRooms.id));
  const slots = await deps.db
    .select()
    .from(conventionSlots)
    .where(eq(conventionSlots.conventionId, id))
    .orderBy(asc(conventionSlots.day), asc(conventionSlots.startTime), asc(conventionSlots.id));
  const signups = await deps.db
    .select()
    .from(conventionSignups)
    .where(eq(conventionSignups.conventionId, id))
    .orderBy(asc(conventionSignups.createdAt), asc(conventionSignups.id));
  const gms = await peopleOf(
    deps.db,
    slots.flatMap((s) => (s.gmUserId ? [s.gmUserId] : [])),
  );
  const dto = (s: SlotRow): ConventionSlotDto => {
    const rows = signups.filter((r) => r.slotId === s.id);
    const queue = rows.filter((r) => r.status === 'queued');
    const mineRow = viewerId === undefined ? undefined : rows.find((r) => r.userId === viewerId);
    return {
      id: s.id,
      roomId: s.roomId,
      day: s.day,
      startTime: s.startTime,
      endTime: s.endTime,
      title: s.title,
      gm: s.gmUserId ? (gms.get(s.gmUserId) ?? null) : null,
      seats: s.seats,
      note: s.note,
      taken: rows.length - queue.length,
      queued: queue.length,
      mine: !mineRow
        ? null
        : mineRow.status === 'signed'
          ? { status: 'signed' }
          : { status: 'queued', position: queue.findIndex((q) => q.id === mineRow.id) + 1 },
    };
  };
  return {
    id: c.id,
    partner: { id: c.partnerId, name: p?.name ?? '', contacts: p?.contacts ?? '' },
    title: c.title,
    description: c.description,
    city: c.city,
    address: c.address,
    startsOn: c.startsOn,
    endsOn: c.endsOn,
    signupUntil: c.signupUntil?.toISOString() ?? null,
    maxSignups: c.maxSignups,
    signupOpen: signupOpen(c, now),
    rooms: rooms.map((r) => ({ id: r.id, name: r.name })),
    slots: slots.map(dto),
    manage,
  };
}

/** `GET /api/conventions/:id/sheets?day=` (організатор): слоти дня зі списками для друку. */
export async function conventionSheets(
  deps: Pick<AppDeps, 'db'>,
  userId: number,
  id: number,
  rawDay: string | null,
): Promise<ConventionSheetsDto> {
  const c = await ownedConvention(deps.db, id, userId);
  const day = rawDay ?? c.startsOn;
  if (day < c.startsOn || day > c.endsOn) throw invalid('bad_day', 'day');
  const rooms = await deps.db
    .select()
    .from(conventionRooms)
    .where(eq(conventionRooms.conventionId, id));
  const slots = await deps.db
    .select()
    .from(conventionSlots)
    .where(and(eq(conventionSlots.conventionId, id), eq(conventionSlots.day, day)))
    .orderBy(asc(conventionSlots.startTime), asc(conventionSlots.roomId), asc(conventionSlots.id));
  const signups = slots.length
    ? await deps.db
        .select()
        .from(conventionSignups)
        .where(
          inArray(
            conventionSignups.slotId,
            slots.map((s) => s.id),
          ),
        )
        .orderBy(asc(conventionSignups.createdAt), asc(conventionSignups.id))
    : [];
  const people = await peopleOf(deps.db, [
    ...signups.map((s) => s.userId),
    ...slots.flatMap((s) => (s.gmUserId ? [s.gmUserId] : [])),
  ]);
  const roomName = new Map(rooms.map((r) => [r.id, r.name]));
  const who = (uid: number) => people.get(uid) ?? { publicId: '', nickname: null };
  return {
    convention: { id: c.id, title: c.title },
    day,
    slots: slots.map((s) => {
      const rows = signups.filter((r) => r.slotId === s.id);
      return {
        id: s.id,
        roomId: s.roomId,
        room: roomName.get(s.roomId) ?? '',
        day: s.day,
        startTime: s.startTime,
        endTime: s.endTime,
        title: s.title,
        gm: s.gmUserId ? who(s.gmUserId) : null,
        seats: s.seats,
        note: s.note,
        players: rows.filter((r) => r.status === 'signed').map((r) => who(r.userId)),
        queue: rows.filter((r) => r.status === 'queued').map((r) => who(r.userId)),
      };
    }),
  };
}

/** Для «Афіші»: конвенти партнерів із живою співпрацею, що ще не скінчились (до `to`). */
export async function posterConventions(
  db: DbLike,
  now: Date,
  to: string | null,
): Promise<(ConventionRow & { partnerName: string; partnerCity: string | null })[]> {
  const live = await db
    .selectDistinct({ id: partnerships.partnerId })
    .from(partnerships)
    .where(liveWhere('convention', today(now)));
  if (live.length === 0) return [];
  const rows = await db
    .select({ c: conventions, name: partners.name, city: partners.city })
    .from(conventions)
    .innerJoin(partners, eq(partners.id, conventions.partnerId))
    .where(
      and(
        inArray(
          conventions.partnerId,
          live.map((l) => l.id),
        ),
        gte(conventions.endsOn, today(now)),
      ),
    );
  return rows
    .filter((r) => to === null || r.c.startsOn <= to)
    .map((r) => ({ ...r.c, partnerName: r.name, partnerCity: r.city }));
}
