import { and, asc, eq, gte, inArray, sql } from 'drizzle-orm';
import {
  meetsAgeRating,
  adminPartnerItemCreateSchema,
  adminPartnerItemPatchSchema,
  shopKitVisibilitySchema,
  type AdminPartnerDto,
  type AdminPartnerItemDto,
  type ShopKitDto,
  type ShopKitShopDto,
} from '@nri/shared';
import type { AppDeps } from '../app.js';
import type { Tx } from '../applications/applications.rules.js';
import type { Db } from '../db/client.js';
import {
  gameSystems,
  games,
  partnerItemClicks,
  partnerItemSystems,
  partnerItems,
  partners,
  partnerships,
} from '../db/schema/index.js';
import { AppError } from '../http/errors.js';
import { isHiddenFromNonGm, viewerAge, type Viewer } from '../games/games.visibility.js';
import { isCoGm } from '../members/co-gm.js';
import { writeLog } from '../moderation/log.js';
import {
  assertEditor,
  assertWebsiteUrl,
  liveWhere,
  partnerById,
  todayKyiv,
} from './partners.service.js';

/** Скільки днів переходів показує адмінка. */
export const CLICKS_WINDOW_DAYS = 30;

type ItemRow = typeof partnerItems.$inferSelect;

const itemSnapshot = (i: ItemRow, systemIds: number[]) => ({
  name: i.name,
  kind: i.kind,
  url: i.url,
  inStock: i.inStock,
  systemIds,
});

/**
 * Товари партнерів для адмінки: системи й переходи за останні 30 днів (за Києвом).
 * `partnerId` у результаті — лише для групування (у DTO партнера його немає).
 */
export async function loadAdminItems(
  db: Db | Tx,
  partnerIds: number[],
  now: Date = new Date(),
): Promise<(AdminPartnerItemDto & { partnerId: number })[]> {
  if (partnerIds.length === 0) return [];
  const rows = await db
    .select()
    .from(partnerItems)
    .where(inArray(partnerItems.partnerId, partnerIds))
    .orderBy(asc(partnerItems.name), asc(partnerItems.id));
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const systems = await db
    .select()
    .from(partnerItemSystems)
    .where(inArray(partnerItemSystems.itemId, ids))
    .orderBy(asc(partnerItemSystems.systemId));
  const since = todayKyiv(new Date(now.getTime() - (CLICKS_WINDOW_DAYS - 1) * 86_400_000));
  const clicks = await db
    .select({
      itemId: partnerItemClicks.itemId,
      n: sql<number>`cast(sum(${partnerItemClicks.clicks}) as unsigned)`,
    })
    .from(partnerItemClicks)
    .where(and(inArray(partnerItemClicks.itemId, ids), gte(partnerItemClicks.day, since)))
    .groupBy(partnerItemClicks.itemId);
  const clicksOf = new Map(clicks.map((c) => [c.itemId, Number(c.n)]));
  return rows.map((r) => ({
    id: r.id,
    partnerId: r.partnerId,
    name: r.name,
    kind: r.kind,
    url: r.url,
    inStock: r.inStock,
    systemIds: systems.filter((s) => s.itemId === r.id).map((s) => s.systemId),
    clicks30: clicksOf.get(r.id) ?? 0,
  }));
}

/** Усі системи мають бути в каталозі, інакше 400 (а не помилка зовнішнього ключа). */
async function assertSystems(tx: Tx, ids: number[]): Promise<void> {
  const found = await tx
    .select({ id: gameSystems.id })
    .from(gameSystems)
    .where(inArray(gameSystems.id, ids));
  if (found.length !== ids.length) {
    throw new AppError(400, 'VALIDATION', { field: 'systemIds', reason: 'unknown_system' });
  }
}

async function itemById(tx: Db | Tx, id: number, lock = false): Promise<ItemRow> {
  const q = tx.select().from(partnerItems).where(eq(partnerItems.id, id));
  const [row] = lock ? await q.for('update') : await q;
  if (!row) throw new AppError(404, 'NOT_FOUND');
  return row;
}

async function systemIdsOf(tx: Db | Tx, itemId: number): Promise<number[]> {
  const rows = await tx
    .select({ id: partnerItemSystems.systemId })
    .from(partnerItemSystems)
    .where(eq(partnerItemSystems.itemId, itemId))
    .orderBy(asc(partnerItemSystems.systemId));
  return rows.map((r) => r.id);
}

/** Повертає свіжого партнера для адмінки (з тим самим виглядом, що й решта дій). */
type AdminDtoLoader<T = AdminPartnerDto> = (db: Db, partnerId: number, now: Date) => Promise<T>;
/** Хто може змінювати товари партнера: типово — адміністрація; кабінет (План 92) — свій. */
type ItemsCheck = (tx: Tx, partnerId: number) => Promise<void>;

/** `POST /api/admin/partners/:id/items` (адмін+). */
export async function createPartnerItem<T = AdminPartnerDto>(
  deps: Pick<AppDeps, 'db'>,
  actorId: number,
  partnerId: number,
  body: unknown,
  load: AdminDtoLoader<T>,
  now: Date = new Date(),
  check?: ItemsCheck,
): Promise<T> {
  const { systemIds, ...input } = adminPartnerItemCreateSchema.parse(body ?? {});
  assertWebsiteUrl(input.url);
  await deps.db.transaction(async (tx) => {
    if (check) await check(tx, partnerId);
    else await assertEditor(tx, actorId);
    const partner = await partnerById(tx, partnerId, true);
    await assertSystems(tx, systemIds);
    const [res] = await tx
      .insert(partnerItems)
      .values({ ...input, partnerId })
      .$returningId();
    await tx
      .insert(partnerItemSystems)
      .values(systemIds.map((systemId) => ({ itemId: res!.id, systemId })));
    const created = await itemById(tx, res!.id);
    await writeLog(tx, {
      actorId,
      action: 'partner_items.create',
      targetType: 'partner',
      targetId: partnerId,
      meta: { name: partner.name, itemId: created.id, after: itemSnapshot(created, systemIds) },
    });
  });
  return load(deps.db, partnerId, now);
}

/** `PATCH /api/admin/partner-items/:id` (адмін+): системи — повним списком. */
export async function patchPartnerItem<T = AdminPartnerDto>(
  deps: Pick<AppDeps, 'db'>,
  actorId: number,
  id: number,
  body: unknown,
  load: AdminDtoLoader<T>,
  now: Date = new Date(),
  check?: ItemsCheck,
): Promise<T> {
  const { systemIds, ...patch } = adminPartnerItemPatchSchema.parse(body ?? {});
  if (patch.url !== undefined) assertWebsiteUrl(patch.url);
  const partnerId = await deps.db.transaction(async (tx) => {
    if (!check) await assertEditor(tx, actorId);
    const prev = await itemById(tx, id, true);
    if (check) await check(tx, prev.partnerId);
    const prevSystems = await systemIdsOf(tx, id);
    // Зміна лише систем теж оновлює `updated_at` товару.
    await tx
      .update(partnerItems)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(partnerItems.id, id));
    if (systemIds) {
      await assertSystems(tx, systemIds);
      await tx.delete(partnerItemSystems).where(eq(partnerItemSystems.itemId, id));
      await tx
        .insert(partnerItemSystems)
        .values(systemIds.map((systemId) => ({ itemId: id, systemId })));
    }
    const next = await itemById(tx, id);
    const partner = await partnerById(tx, prev.partnerId);
    await writeLog(tx, {
      actorId,
      action: 'partner_items.update',
      targetType: 'partner',
      targetId: prev.partnerId,
      meta: {
        name: partner.name,
        itemId: id,
        before: itemSnapshot(prev, prevSystems),
        after: itemSnapshot(next, await systemIdsOf(tx, id)),
      },
    });
    return prev.partnerId;
  });
  return load(deps.db, partnerId, now);
}

/** `DELETE /api/admin/partner-items/:id` (адмін+). */
export async function deletePartnerItem<T = AdminPartnerDto>(
  deps: Pick<AppDeps, 'db'>,
  actorId: number,
  id: number,
  load: AdminDtoLoader<T>,
  now: Date = new Date(),
  check?: ItemsCheck,
): Promise<T> {
  const partnerId = await deps.db.transaction(async (tx) => {
    if (!check) await assertEditor(tx, actorId);
    const prev = await itemById(tx, id, true);
    if (check) await check(tx, prev.partnerId);
    const prevSystems = await systemIdsOf(tx, id);
    const partner = await partnerById(tx, prev.partnerId);
    await tx.delete(partnerItems).where(eq(partnerItems.id, id));
    await writeLog(tx, {
      actorId,
      action: 'partner_items.delete',
      targetType: 'partner',
      targetId: prev.partnerId,
      meta: { name: partner.name, itemId: id, before: itemSnapshot(prev, prevSystems) },
    });
    return prev.partnerId;
  });
  return load(deps.db, partnerId, now);
}

/** Майстер або співмайстер гри. */
async function canManageShopKit(
  db: Db,
  game: { id: number; gmUserId: number },
  userId: number | undefined,
): Promise<boolean> {
  if (userId === undefined) return false;
  return game.gmUserId === userId || (await isCoGm(db, game.id, userId));
}

async function gameForShopKit(db: Db, gameId: number) {
  const [game] = await db
    .select({
      id: games.id,
      gmUserId: games.gmUserId,
      systemId: games.systemId,
      format: games.format,
      city: games.city,
      hidden: games.shopKitHidden,
      status: games.status,
      publishedAt: games.publishedAt,
      ageRating: games.ageRating,
    })
    .from(games)
    .where(eq(games.id, gameId));
  if (!game) throw new AppError(404, 'NOT_FOUND');
  return game;
}

/**
 * `GET /api/games/:id/shop-kit`: товари в наявності для системи гри від крамниць із живою
 * співпрацею `shop_kit`. Порядок: крамниці з міста офлайн-гри, далі за назвою; товари — за
 * назвою. Схований блок — порожньо для всіх, крім майстрів (вони бачать, що сховали).
 */
export async function getShopKit(
  deps: Pick<AppDeps, 'db'>,
  viewer: Viewer,
  gameId: number,
  now: Date = new Date(),
): Promise<ShopKitDto> {
  const game = await gameForShopKit(deps.db, gameId);
  const isGm = viewer?.userId === game.gmUserId;
  // Ті самі правила видимості, що й у сторінки гри: неопублікована — 404 для всіх, крім
  // майстра; вікова позначка, якої глядач не проходить, — без блоку.
  if (isHiddenFromNonGm(game) && !isGm) throw new AppError(404, 'NOT_FOUND');
  const canHide = await canManageShopKit(deps.db, game, viewer?.userId);
  const base = { hidden: game.hidden, canHide, shops: [] as ShopKitShopDto[] };
  if (game.systemId === null || (game.hidden && !canHide)) return base;
  if (!isGm && !meetsAgeRating(viewerAge(viewer, now), game.ageRating)) return base;
  const today = todayKyiv(now);
  const rows = await deps.db
    .selectDistinct({
      itemId: partnerItems.id,
      itemName: partnerItems.name,
      kind: partnerItems.kind,
      partnerId: partners.id,
      partnerName: partners.name,
      city: partners.city,
      logoUrl: partners.logoUrl,
    })
    .from(partnerItems)
    .innerJoin(partnerItemSystems, eq(partnerItemSystems.itemId, partnerItems.id))
    .innerJoin(partners, eq(partners.id, partnerItems.partnerId))
    .innerJoin(partnerships, eq(partnerships.partnerId, partners.id))
    .where(
      and(
        eq(partnerItemSystems.systemId, game.systemId),
        eq(partnerItems.inStock, true),
        liveWhere('shop_kit', today),
      ),
    );
  const byPartner = new Map<number, ShopKitShopDto>();
  for (const r of rows) {
    let shop = byPartner.get(r.partnerId);
    if (!shop) {
      shop = {
        partner: { id: r.partnerId, name: r.partnerName, city: r.city, logoUrl: r.logoUrl },
        items: [],
      };
      byPartner.set(r.partnerId, shop);
    }
    shop.items.push({ id: r.itemId, name: r.itemName, kind: r.kind });
  }
  const local = (s: ShopKitShopDto) =>
    game.format === 'offline' &&
    !!game.city &&
    !!s.partner.city &&
    s.partner.city.trim().toLocaleLowerCase('uk') === game.city.trim().toLocaleLowerCase('uk');
  const shops = [...byPartner.values()].sort(
    (a, b) =>
      Number(local(b)) - Number(local(a)) ||
      a.partner.name.localeCompare(b.partner.name, 'uk') ||
      a.partner.id - b.partner.id,
  );
  for (const s of shops) {
    s.items.sort((a, b) => a.name.localeCompare(b.name, 'uk') || a.id - b.id);
  }
  return { ...base, shops };
}

/** `PUT /api/games/:id/shop-kit` — майстер чи співмайстер ховає або повертає блок. */
export async function setShopKitHidden(
  deps: Pick<AppDeps, 'db'>,
  viewer: NonNullable<Viewer>,
  gameId: number,
  body: unknown,
): Promise<ShopKitDto> {
  const { hidden } = shopKitVisibilitySchema.parse(body ?? {});
  const game = await gameForShopKit(deps.db, gameId);
  if (!(await canManageShopKit(deps.db, game, viewer.userId))) {
    throw new AppError(403, 'FORBIDDEN');
  }
  // Не «оновлення гри» для гравців: `updated_at` лишається (як `keepUpdatedAt`).
  await deps.db
    .update(games)
    .set({ shopKitHidden: hidden, updatedAt: sql`${games.updatedAt}` })
    .where(eq(games.id, gameId));
  return getShopKit(deps, viewer, gameId);
}

/**
 * `GET /api/partner-items/:id/go`: адреса товару, якщо він зараз показується (у наявності, жива
 * `shop_kit`), і +1 перехід за сьогодні; інакше `null` (→ 404). Хто перейшов — не пишемо.
 */
export async function followPartnerItem(
  deps: Pick<AppDeps, 'db'>,
  id: number,
  count = true,
  now: Date = new Date(),
): Promise<string | null> {
  const today = todayKyiv(now);
  const [row] = await deps.db
    .select({ url: partnerItems.url })
    .from(partnerItems)
    .innerJoin(partnerships, eq(partnerships.partnerId, partnerItems.partnerId))
    .where(
      and(eq(partnerItems.id, id), eq(partnerItems.inStock, true), liveWhere('shop_kit', today)),
    )
    .limit(1);
  if (!row) return null;
  if (!count) return row.url;
  await deps.db
    .insert(partnerItemClicks)
    .values({ itemId: id, day: today, clicks: 1 })
    .onDuplicateKeyUpdate({ set: { clicks: sql`${partnerItemClicks.clicks} + 1` } });
  return row.url;
}
