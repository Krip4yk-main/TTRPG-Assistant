import { and, asc, eq, gte, inArray, isNotNull, isNull, lt, lte, or } from 'drizzle-orm';
import {
  PARTNERSHIP_ENDING_NOTICE_DAYS,
  adminPartnerCreateSchema,
  adminPartnerPatchSchema,
  adminPartnershipCreateSchema,
  adminPartnershipPatchSchema,
  isPartnershipLive,
  localDate,
  type AdminPartnerDto,
  type AdminPartnerItemDto,
  type AdminPartnershipDto,
  type PartnerDto,
  type PartnershipType,
} from '@nri/shared';
import type { AppDeps } from '../app.js';
import type { Tx } from '../applications/applications.rules.js';
import type { Db } from '../db/client.js';
import { partnerMembers, partners, partnerships, users } from '../db/schema/index.js';
import { AppError } from '../http/errors.js';
import { assertImageUrl } from '../http/image-url.js';
import { SafeFetchError, assertFetchableUrl } from '../http/safe-fetch.js';
import { logger } from '../lib/logger.js';
import { notifyStaff } from '../moderation/guest-reports.js';
import { writeLog } from '../moderation/log.js';
import { assertCan } from '../moderation/permissions.js';
import { actorRole } from '../moderation/sanctions.service.js';
import { emitNotificationsNew } from '../notifications/notifications.service.js';
import { evictSitemap } from '../seo/sitemap-cache.js';
import { findUserByHandle, liveClubIds } from './clubs.service.js';
import { loadAdminItems } from './partner-items.service.js';
import { adminSponsorStats } from './sponsor-block.service.js';
import { adminWidgetViews } from './widgets.service.js';

/** Дата для строків співпраці — завжди за Києвом (так її вводить адміністрація). */
export const PARTNERS_TZ = 'Europe/Kyiv';
export const todayKyiv = (now: Date = new Date()): string => localDate(now, PARTNERS_TZ);

/** Ключ кешу містить дату: о півночі список сам перераховується (строки — у днях). */
export const partnersCacheKey = (today: string): string => `partners:v1:${today}`;
export const PARTNERS_TTL_SECONDS = 5 * 60;
/** Кеш браузера й проксі — коротший за Redis (Redis скидається змінами в адмінці, чужий — ні). */
export const PARTNERS_BROWSER_TTL_SECONDS = 60;

type PartnerRow = typeof partners.$inferSelect;
type PartnershipRow = typeof partnerships.$inferSelect;
type Deps = Pick<AppDeps, 'db' | 'redis' | 'imageUrlChecker'>;

const toPublicDto = (p: PartnerRow): PartnerDto => ({
  id: p.id,
  name: p.name,
  kind: p.kind,
  city: p.city,
  description: p.description,
  logoUrl: p.logoUrl,
  websiteUrl: p.websiteUrl,
  contacts: p.contacts,
  verified: p.verifiedAt !== null,
});

const toPartnershipDto = (s: PartnershipRow, today: string): AdminPartnershipDto => ({
  id: s.id,
  partnerId: s.partnerId,
  type: s.type as PartnershipType,
  status: s.status,
  startsOn: s.startsOn,
  endsOn: s.endsOn,
  terms: s.terms,
  live: isPartnershipLive(s, today),
  createdAt: s.createdAt.toISOString(),
  updatedAt: s.updatedAt.toISOString(),
});

const toAdminDto = (
  p: PartnerRow,
  ships: PartnershipRow[],
  today: string,
  items: (AdminPartnerItemDto & { partnerId: number })[] = [],
  owners: Map<number, { publicId: string; nickname: string | null }> = new Map(),
): AdminPartnerDto => ({
  ...toPublicDto(p),
  owner: (p.ownerUserId && owners.get(p.ownerUserId)) || null,
  contact: p.contact,
  note: p.note,
  partnerships: ships.filter((s) => s.partnerId === p.id).map((s) => toPartnershipDto(s, today)),
  items: items
    .filter((i) => i.partnerId === p.id)
    .map((i) => ({
      id: i.id,
      name: i.name,
      kind: i.kind,
      url: i.url,
      inStock: i.inStock,
      systemIds: i.systemIds,
      clicks30: i.clicks30,
    })),
  createdAt: p.createdAt.toISOString(),
  updatedAt: p.updatedAt.toISOString(),
});

const partnerSnapshot = (p: PartnerRow) => ({
  name: p.name,
  ownerUserId: p.ownerUserId,
  kind: p.kind,
  city: p.city,
  description: p.description,
  logoUrl: p.logoUrl,
  websiteUrl: p.websiteUrl,
  verified: p.verifiedAt !== null,
});

const shipSnapshot = (s: PartnershipRow) => ({
  type: s.type,
  status: s.status,
  startsOn: s.startsOn,
  endsOn: s.endsOn,
});

/** Умова SQL «жива співпраця типу `type` на дату `today`» (та сама, що `isPartnershipLive`). */
export const liveWhere = (type: PartnershipType, today: string) =>
  and(
    eq(partnerships.type, type),
    eq(partnerships.status, 'active'),
    lte(partnerships.startsOn, today),
    or(isNull(partnerships.endsOn), gte(partnerships.endsOn, today)),
  );

/** Ключ кешу типів живої співпраці (публічна конфігурація: які блоки сайт узагалі показує). */
export const liveTypesCacheKey = (today: string): string => `partners:types:v1:${today}`;

/** Типи, для яких сьогодні є хоч одна жива співпраця (кеш 5 хв, скидається змінами). */
export async function getLiveTypes(
  deps: Pick<AppDeps, 'db' | 'redis'>,
  now: Date = new Date(),
): Promise<PartnershipType[]> {
  const today = todayKyiv(now);
  const key = liveTypesCacheKey(today);
  try {
    const cached = await deps.redis.get(key);
    if (cached) return JSON.parse(cached) as PartnershipType[];
  } catch {
    // Кеш недоступний — читаємо з БД.
  }
  const rows = await deps.db
    .selectDistinct({ type: partnerships.type })
    .from(partnerships)
    .where(
      and(
        eq(partnerships.status, 'active'),
        lte(partnerships.startsOn, today),
        or(isNull(partnerships.endsOn), gte(partnerships.endsOn, today)),
      ),
    );
  const types = rows.map((r) => r.type as PartnershipType).sort();
  try {
    await deps.redis.set(key, JSON.stringify(types), 'EX', PARTNERS_TTL_SECONDS);
  } catch {
    // Не критично.
  }
  return types;
}

/** Чи є крамниця з живою співпрацею «Що потрібно для гри» (План 83). */
export async function hasLiveShopKit(deps: Pick<AppDeps, 'db' | 'redis'>): Promise<boolean> {
  return (await getLiveTypes(deps)).includes('shop_kit');
}

/** Партнери з живою співпрацею `listing` — за назвою. */
async function loadListed(db: Db, today: string): Promise<{ items: PartnerDto[] }> {
  const rows = await db
    .selectDistinct({ p: partners })
    .from(partners)
    .innerJoin(partnerships, eq(partnerships.partnerId, partners.id))
    .where(liveWhere('listing', today))
    .orderBy(asc(partners.name), asc(partners.id));
  const clubs = await liveClubIds(
    db,
    new Date(`${today}T12:00:00Z`),
    rows.map((r) => r.p.id),
  );
  return {
    items: rows.map((r) => ({
      ...toPublicDto(r.p),
      ...(clubs.has(r.p.id) ? { club: true as const } : {}),
    })),
  };
}

/** `GET /api/partners` (публічно): кеш у Redis на 5 хвилин, скидається змінами в адмінці. */
export async function getPublicPartners(
  deps: Pick<AppDeps, 'db' | 'redis'>,
  now: Date = new Date(),
): Promise<{ items: PartnerDto[] }> {
  const today = todayKyiv(now);
  const key = partnersCacheKey(today);
  try {
    const cached = await deps.redis.get(key);
    if (cached) return JSON.parse(cached) as { items: PartnerDto[] };
  } catch {
    // Кеш недоступний — читаємо з БД.
  }
  const dto = await loadListed(deps.db, today);
  try {
    await deps.redis.set(key, JSON.stringify(dto), 'EX', PARTNERS_TTL_SECONDS);
  } catch {
    // Не критично.
  }
  return dto;
}

/** Чи є бодай один партнер на сторінці «Партнери» (посилання в підвалі, sitemap). */
export async function hasListedPartners(deps: Pick<AppDeps, 'db' | 'redis'>): Promise<boolean> {
  return (await getPublicPartners(deps)).items.length > 0;
}

/** Те саме, але збій БД — «партнерів немає» (прев'ю, sitemap не мають падати через партнерів). */
export async function hasListedPartnersSafe(deps: Pick<AppDeps, 'db' | 'redis'>): Promise<boolean> {
  try {
    return await hasListedPartners(deps);
  } catch (err) {
    logger.error({ err }, '[partners] listed check failed');
    return false;
  }
}

/** Повторне скидання кешу: читач, що встиг прочитати БД до зміни, міг записати старий список. */
export const PARTNERS_REEVICT_MS = 2000;

/** Скидає кеш публічного списку (сьогодні й завтра — на випадок зміни біля півночі) і sitemap. */
export async function invalidatePartners(
  deps: Pick<AppDeps, 'redis'>,
  now = new Date(),
): Promise<void> {
  const days = [todayKyiv(now), todayKyiv(new Date(now.getTime() + 86_400_000))];
  const keys = days.flatMap((d) => [partnersCacheKey(d), liveTypesCacheKey(d)]);
  const evict = async () => {
    try {
      await deps.redis.del(...keys);
    } catch (err) {
      logger.error({ err }, '[partners] cache invalidation failed');
    }
  };
  await evict();
  setTimeout(() => void evict(), PARTNERS_REEVICT_MS).unref();
  await evictSitemap(deps);
}

/** Власник клубу (План 84) за нікнеймом чи публічним id; не знайдено → 400 біля поля. */
async function ownerIdOf(db: Db | Tx, handle: string | null): Promise<number | null> {
  if (handle === null) return null;
  const user = await findUserByHandle(db, handle);
  if (!user) throw new AppError(400, 'VALIDATION', { field: 'owner', reason: 'user_not_found' });
  return user.id;
}

/** Власники партнерів для адмінки. */
async function ownersOf(
  db: Db | Tx,
  rows: PartnerRow[],
): Promise<Map<number, { publicId: string; nickname: string | null }>> {
  const ids = [...new Set(rows.map((r) => r.ownerUserId).filter((x): x is number => !!x))];
  if (ids.length === 0) return new Map();
  const found = await db
    .select({ id: users.id, publicId: users.publicId, nickname: users.nickname })
    .from(users)
    .where(inArray(users.id, ids));
  return new Map(found.map((u) => [u.id, { publicId: u.publicId, nickname: u.nickname }]));
}

/** Роль — з БД (не з кешу сесії): зниження ролі діє одразу. */
export async function assertEditor(db: Db | Tx, actorId: number): Promise<void> {
  assertCan(await actorRole(db, actorId), 'partners.edit');
}

/** Сайт партнера не завантажуємо, але правила адреси ті самі, що для картинок. */
export function assertWebsiteUrl(raw: string): void {
  try {
    assertFetchableUrl(new URL(raw));
  } catch (err) {
    if (err instanceof SafeFetchError || err instanceof TypeError) {
      throw new AppError(422, 'IMAGE_URL_INVALID', {
        field: 'websiteUrl',
        reason: 'forbidden_address',
      });
    }
    throw err;
  }
}

export async function partnerById(tx: Db | Tx, id: number, lock = false): Promise<PartnerRow> {
  const q = tx.select().from(partners).where(eq(partners.id, id));
  const [row] = lock ? await q.for('update') : await q;
  if (!row) throw new AppError(404, 'NOT_FOUND');
  return row;
}

async function shipById(tx: Db | Tx, id: number, lock = false): Promise<PartnershipRow> {
  const q = tx.select().from(partnerships).where(eq(partnerships.id, id));
  const [row] = lock ? await q.for('update') : await q;
  if (!row) throw new AppError(404, 'NOT_FOUND');
  return row;
}

export async function adminDtoById(db: Db | Tx, id: number, now: Date): Promise<AdminPartnerDto> {
  const p = await partnerById(db, id);
  const ships = await db
    .select()
    .from(partnerships)
    .where(eq(partnerships.partnerId, id))
    .orderBy(asc(partnerships.startsOn), asc(partnerships.id));
  const views = await adminWidgetViews(db, [id], now);
  const stats = await adminSponsorStats(db, [id], now);
  return {
    ...toAdminDto(
      p,
      ships,
      todayKyiv(now),
      await loadAdminItems(db, [id], now),
      await ownersOf(db, [p]),
    ),
    widgetViews: views.get(id) ?? null,
    sponsorStats: stats.get(id) ?? null,
  };
}

/** `GET /api/admin/partners` (адмін+): усі партнери зі співпрацями, за назвою. */
export async function listAdminPartners(
  deps: Pick<AppDeps, 'db'>,
  actorId: number,
  now: Date = new Date(),
): Promise<{ items: AdminPartnerDto[] }> {
  await assertEditor(deps.db, actorId);
  const rows = await deps.db.select().from(partners).orderBy(asc(partners.name), asc(partners.id));
  const ships = rows.length
    ? await deps.db
        .select()
        .from(partnerships)
        .where(
          inArray(
            partnerships.partnerId,
            rows.map((r) => r.id),
          ),
        )
        .orderBy(asc(partnerships.startsOn), asc(partnerships.id))
    : [];
  const today = todayKyiv(now);
  const items = await loadAdminItems(
    deps.db,
    rows.map((r) => r.id),
    now,
  );
  const owners = await ownersOf(deps.db, rows);
  const views = await adminWidgetViews(
    deps.db,
    rows.map((r) => r.id),
    now,
  );
  const stats = await adminSponsorStats(
    deps.db,
    rows.map((r) => r.id),
    now,
  );
  return {
    items: rows.map((r) => ({
      ...toAdminDto(r, ships, today, items, owners),
      widgetViews: views.get(r.id) ?? null,
      sponsorStats: stats.get(r.id) ?? null,
    })),
  };
}

/** `POST /api/admin/partners` (адмін+). */
export async function createPartner(
  deps: Deps,
  actorId: number,
  body: unknown,
  now: Date = new Date(),
): Promise<AdminPartnerDto> {
  const input = adminPartnerCreateSchema.parse(body ?? {});
  // Зовнішній запит (перевірка логотипа) — лише для персоналу й поза транзакцією.
  await assertEditor(deps.db, actorId);
  if (input.websiteUrl !== null) assertWebsiteUrl(input.websiteUrl);
  if (input.logoUrl !== null) await assertImageUrl(deps, 'logoUrl', input.logoUrl);
  const id = await deps.db.transaction(async (tx) => {
    await assertEditor(tx, actorId);
    const { owner, ...fields } = input;
    const [res] = await tx
      .insert(partners)
      .values({ ...fields, ownerUserId: await ownerIdOf(tx, owner) })
      .$returningId();
    const created = await partnerById(tx, res!.id);
    await writeLog(tx, {
      actorId,
      action: 'partners.create',
      targetType: 'partner',
      targetId: created.id,
      meta: { name: created.name, after: partnerSnapshot(created) },
    });
    return created.id;
  });
  // Новий партнер без співпраці на сайті не з'являється — кеш скидати не треба.
  return adminDtoById(deps.db, id, now);
}

/** `PATCH /api/admin/partners/:id` (адмін+): логотип перевіряється, лише якщо змінився. */
export async function patchPartner(
  deps: Deps,
  actorId: number,
  id: number,
  body: unknown,
  now: Date = new Date(),
): Promise<AdminPartnerDto> {
  const patch = adminPartnerPatchSchema.parse(body ?? {});
  await assertEditor(deps.db, actorId);
  const current = await partnerById(deps.db, id);
  if (patch.websiteUrl != null) assertWebsiteUrl(patch.websiteUrl);
  if (patch.logoUrl != null && patch.logoUrl !== current.logoUrl) {
    await assertImageUrl(deps, 'logoUrl', patch.logoUrl);
  }
  await deps.db.transaction(async (tx) => {
    await assertEditor(tx, actorId);
    const prev = await partnerById(tx, id, true);
    const { owner, verified, ...fields } = patch;
    await tx
      .update(partners)
      .set({
        ...fields,
        ...(owner === undefined ? {} : { ownerUserId: await ownerIdOf(tx, owner) }),
        // Позначка ставиться один раз (дата першої перевірки), знімається — повністю.
        ...(verified === undefined
          ? {}
          : { verifiedAt: verified ? (prev.verifiedAt ?? now) : null }),
      })
      .where(eq(partners.id, id));
    const next = await partnerById(tx, id);
    // Новий власник — більше не координатор (План 92).
    if (next.ownerUserId !== null && next.ownerUserId !== prev.ownerUserId) {
      await tx
        .delete(partnerMembers)
        .where(and(eq(partnerMembers.partnerId, id), eq(partnerMembers.userId, next.ownerUserId)));
    }
    await writeLog(tx, {
      actorId,
      action: 'partners.update',
      targetType: 'partner',
      targetId: id,
      meta: {
        name: next.name,
        before: partnerSnapshot(prev),
        after: partnerSnapshot(next),
        // Приватні поля — без тексту, лише що змінилося.
        changedPrivate: (['contact', 'note'] as const).filter((k) => prev[k] !== next[k]),
      },
    });
  });
  await invalidatePartners(deps, now);
  return adminDtoById(deps.db, id, now);
}

/** `DELETE /api/admin/partners/:id` (адмін+): разом зі співпрацями; у журналі — знімок. */
export async function deletePartner(
  deps: Pick<AppDeps, 'db' | 'redis'>,
  actorId: number,
  id: number,
): Promise<void> {
  await deps.db.transaction(async (tx) => {
    await assertEditor(tx, actorId);
    const prev = await partnerById(tx, id, true);
    const ships = await tx.select().from(partnerships).where(eq(partnerships.partnerId, id));
    // Товари видаляються разом із партнером (cascade) — знімок їх у тому ж записі журналу.
    const items = await loadAdminItems(tx, [id]);
    await tx.delete(partners).where(eq(partners.id, id));
    await writeLog(tx, {
      actorId,
      action: 'partners.delete',
      targetType: 'partner',
      targetId: id,
      meta: {
        name: prev.name,
        before: partnerSnapshot(prev),
        partnerships: ships.map(shipSnapshot),
        items: items.map((i) => ({
          name: i.name,
          kind: i.kind,
          url: i.url,
          systemIds: i.systemIds,
        })),
      },
    });
  });
  await invalidatePartners(deps);
}

/** `POST /api/admin/partners/:id/partnerships` (адмін+). */
export async function createPartnership(
  deps: Pick<AppDeps, 'db' | 'redis'>,
  actorId: number,
  partnerId: number,
  body: unknown,
  now: Date = new Date(),
): Promise<AdminPartnerDto> {
  const input = adminPartnershipCreateSchema.parse(body ?? {});
  await deps.db.transaction(async (tx) => {
    await assertEditor(tx, actorId);
    const partner = await partnerById(tx, partnerId, true);
    const [res] = await tx
      .insert(partnerships)
      .values({ ...input, partnerId })
      .$returningId();
    const created = await shipById(tx, res!.id);
    await writeLog(tx, {
      actorId,
      action: 'partnerships.create',
      targetType: 'partner',
      targetId: partnerId,
      meta: { name: partner.name, partnershipId: created.id, after: shipSnapshot(created) },
    });
  });
  await invalidatePartners(deps, now);
  return adminDtoById(deps.db, partnerId, now);
}

/**
 * `PATCH /api/admin/partnerships/:id` (адмін+). Кінець раніше за початок (з урахуванням
 * незмінених дат) → 422. Зміна кінця скидає позначку «сповіщення вже надіслано».
 */
export async function patchPartnership(
  deps: Pick<AppDeps, 'db' | 'redis'>,
  actorId: number,
  id: number,
  body: unknown,
  now: Date = new Date(),
): Promise<AdminPartnerDto> {
  const patch = adminPartnershipPatchSchema.parse(body ?? {});
  const partnerId = await deps.db.transaction(async (tx) => {
    await assertEditor(tx, actorId);
    const prev = await shipById(tx, id, true);
    const startsOn = patch.startsOn ?? prev.startsOn;
    const endsOn = patch.endsOn === undefined ? prev.endsOn : patch.endsOn;
    if (endsOn !== null && endsOn < startsOn) {
      throw new AppError(400, 'VALIDATION', { field: 'endsOn', reason: 'before_start' });
    }
    const endChanged = patch.endsOn !== undefined && patch.endsOn !== prev.endsOn;
    await tx
      .update(partnerships)
      .set({ ...patch, ...(endChanged ? { endingNotifiedAt: null } : {}) })
      .where(eq(partnerships.id, id));
    const next = await shipById(tx, id);
    const partner = await partnerById(tx, prev.partnerId);
    await writeLog(tx, {
      actorId,
      action: 'partnerships.update',
      targetType: 'partner',
      targetId: prev.partnerId,
      meta: {
        name: partner.name,
        partnershipId: id,
        before: shipSnapshot(prev),
        after: shipSnapshot(next),
        termsChanged: prev.terms !== next.terms,
      },
    });
    return prev.partnerId;
  });
  await invalidatePartners(deps, now);
  return adminDtoById(deps.db, partnerId, now);
}

/** `DELETE /api/admin/partnerships/:id` (адмін+). */
export async function deletePartnership(
  deps: Pick<AppDeps, 'db' | 'redis'>,
  actorId: number,
  id: number,
  now: Date = new Date(),
): Promise<AdminPartnerDto> {
  const partnerId = await deps.db.transaction(async (tx) => {
    await assertEditor(tx, actorId);
    const prev = await shipById(tx, id, true);
    const partner = await partnerById(tx, prev.partnerId);
    await tx.delete(partnerships).where(eq(partnerships.id, id));
    await writeLog(tx, {
      actorId,
      action: 'partnerships.delete',
      targetType: 'partner',
      targetId: prev.partnerId,
      meta: { name: partner.name, partnershipId: id, before: shipSnapshot(prev) },
    });
    return prev.partnerId;
  });
  await invalidatePartners(deps, now);
  return adminDtoById(deps.db, partnerId, now);
}

/**
 * Щоденний крок: (1) живі співпраці, що закінчуються за ≤ 7 днів, — одне сповіщення персоналу
 * (адмін і власник) на співпрацю; (2) увімкнені з минулим кінцем → `ended` (журнал без автора).
 * Повертає кількість змінених співпраць.
 */
export async function runPartnershipsDaily(
  deps: Pick<AppDeps, 'db' | 'redis' | 'env' | 'realtime'>,
  now: Date = new Date(),
): Promise<number> {
  const today = todayKyiv(now);
  const noticeBy = todayKyiv(new Date(now.getTime() + PARTNERSHIP_ENDING_NOTICE_DAYS * 86_400_000));
  let changed = 0;

  const ending = await deps.db
    .select({ id: partnerships.id })
    .from(partnerships)
    .where(
      and(
        eq(partnerships.status, 'active'),
        lte(partnerships.startsOn, today),
        isNotNull(partnerships.endsOn),
        gte(partnerships.endsOn, today),
        lte(partnerships.endsOn, noticeBy),
        isNull(partnerships.endingNotifiedAt),
      ),
    );
  for (const { id } of ending) {
    const rows = await deps.db.transaction(async (tx) => {
      const ship = await shipById(tx, id, true);
      if (ship.endingNotifiedAt || !ship.endsOn) return [];
      const partner = await partnerById(tx, ship.partnerId);
      await tx.update(partnerships).set({ endingNotifiedAt: now }).where(eq(partnerships.id, id));
      return notifyStaff(deps, tx, ['admin', 'owner'], {
        type: 'partnership.ending',
        params: { partnerName: partner.name, endsOn: ship.endsOn },
      });
    });
    emitNotificationsNew(deps, rows);
    changed++;
  }

  const expired = await deps.db
    .select({ id: partnerships.id })
    .from(partnerships)
    .where(and(eq(partnerships.status, 'active'), lt(partnerships.endsOn, today)));
  for (const { id } of expired) {
    await deps.db.transaction(async (tx) => {
      const ship = await shipById(tx, id, true);
      if (ship.status !== 'active' || !ship.endsOn || ship.endsOn >= today) return;
      const partner = await partnerById(tx, ship.partnerId);
      await tx.update(partnerships).set({ status: 'ended' }).where(eq(partnerships.id, id));
      await writeLog(tx, {
        actorId: null,
        action: 'partnerships.expire',
        targetType: 'partner',
        targetId: ship.partnerId,
        meta: { name: partner.name, partnershipId: id, endsOn: ship.endsOn },
      });
    });
    changed++;
  }
  if (expired.length) await invalidatePartners(deps, now);
  return changed;
}
