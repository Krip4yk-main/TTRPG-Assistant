import { asc, eq, max } from 'drizzle-orm';
import {
  adminSponsorCreateSchema,
  adminSponsorMoveSchema,
  adminSponsorPatchSchema,
  type AdminSponsorDto,
  type SponsorDto,
} from '@nri/shared';
import type { AppDeps } from '../app.js';
import type { Tx } from '../applications/applications.rules.js';
import type { Db } from '../db/client.js';
import { sponsors } from '../db/schema/index.js';
import { AppError } from '../http/errors.js';
import { assertImageUrl } from '../http/image-url.js';
import { SafeFetchError, assertFetchableUrl } from '../http/safe-fetch.js';
import { logger } from '../lib/logger.js';
import { writeLog } from '../moderation/log.js';
import { assertCan } from '../moderation/permissions.js';
import { actorRole } from '../moderation/sanctions.service.js';

export const SPONSORS_CACHE_KEY = 'sponsors:v1';
/** 5 хвилин: зміни в адмінці скидають кеш, TTL обмежує застарілість після гонки з читачем. */
export const SPONSORS_TTL_SECONDS = 5 * 60;
/**
 * Кеш браузера й проміжних проксі — коротший за Redis: Redis скидається кожною зміною в адмінці,
 * а чужий кеш — ні, тож зміна стає видимою щонайбільше за хвилину.
 */
export const SPONSORS_BROWSER_TTL_SECONDS = 60;

type SponsorRow = typeof sponsors.$inferSelect;
type Deps = Pick<AppDeps, 'db' | 'redis' | 'imageUrlChecker'>;

const ORDER = [asc(sponsors.sort), asc(sponsors.id)] as const;

const toPublicDto = (s: SponsorRow): SponsorDto => ({
  id: s.id,
  name: s.name,
  description: s.description,
  logoUrl: s.logoUrl,
  websiteUrl: s.websiteUrl,
});

const toAdminDto = (s: SponsorRow): AdminSponsorDto => ({
  ...toPublicDto(s),
  sort: s.sort,
  status: s.status,
  createdAt: s.createdAt.toISOString(),
  updatedAt: s.updatedAt.toISOString(),
});

const snapshot = (s: SponsorRow) => ({
  name: s.name,
  description: s.description,
  logoUrl: s.logoUrl,
  websiteUrl: s.websiteUrl,
  sort: s.sort,
  status: s.status,
});

/** Публічний список з БД: лише опубліковані. */
async function loadPublished(db: Db): Promise<{ items: SponsorDto[] }> {
  const rows = await db
    .select()
    .from(sponsors)
    .where(eq(sponsors.status, 'published'))
    .orderBy(...ORDER);
  return { items: rows.map(toPublicDto) };
}

/** `GET /api/sponsors` (публічно): кеш у Redis на 5 хвилин, скидається змінами в адмінці. */
export async function getPublicSponsors(
  deps: Pick<AppDeps, 'db' | 'redis'>,
): Promise<{ items: SponsorDto[] }> {
  try {
    const cached = await deps.redis.get(SPONSORS_CACHE_KEY);
    if (cached) return JSON.parse(cached) as { items: SponsorDto[] };
  } catch {
    // Кеш недоступний — читаємо з БД.
  }
  const dto = await loadPublished(deps.db);
  try {
    await deps.redis.set(SPONSORS_CACHE_KEY, JSON.stringify(dto), 'EX', SPONSORS_TTL_SECONDS);
  } catch {
    // Не критично.
  }
  return dto;
}

async function invalidate(deps: Pick<AppDeps, 'redis'>): Promise<void> {
  try {
    await deps.redis.del(SPONSORS_CACHE_KEY);
  } catch (err) {
    logger.error({ err }, '[sponsors] cache invalidation failed');
  }
}

/** Роль — з БД (не з кешу сесії): зниження ролі діє одразу. */
async function assertEditor(db: Db | Tx, actorId: number): Promise<void> {
  assertCan(await actorRole(db, actorId), 'sponsors.edit');
}

/**
 * Сайт спонсора не завантажуємо (лише посилання для людей), але правила адреси ті самі, що для
 * картинок: https, без логіна/пароля, стандартний порт, без приватних і внутрішніх адрес.
 */
function assertWebsiteUrl(raw: string): void {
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

async function lockedRow(tx: Tx, id: number): Promise<SponsorRow> {
  const [row] = await tx.select().from(sponsors).where(eq(sponsors.id, id)).for('update');
  if (!row) throw new AppError(404, 'NOT_FOUND');
  return row;
}

async function rowById(tx: Db | Tx, id: number): Promise<SponsorRow> {
  const [row] = await tx.select().from(sponsors).where(eq(sponsors.id, id));
  return row!;
}

/** `GET /api/admin/sponsors` (адмін+): усі, зокрема чернетки, за порядком. */
export async function listAdminSponsors(
  deps: Pick<AppDeps, 'db'>,
  actorId: number,
): Promise<{ items: AdminSponsorDto[] }> {
  await assertEditor(deps.db, actorId);
  const rows = await deps.db
    .select()
    .from(sponsors)
    .orderBy(...ORDER);
  return { items: rows.map(toAdminDto) };
}

/** `POST /api/admin/sponsors` (адмін+): без `sort` — у кінець списку. */
export async function createSponsor(
  deps: Deps,
  actorId: number,
  body: unknown,
): Promise<AdminSponsorDto> {
  const input = adminSponsorCreateSchema.parse(body ?? {});
  // Зовнішній запит — лише для персоналу й поза транзакцією.
  await assertEditor(deps.db, actorId);
  if (input.websiteUrl !== null) assertWebsiteUrl(input.websiteUrl);
  await assertImageUrl(deps, 'logoUrl', input.logoUrl);
  const row = await deps.db.transaction(async (tx) => {
    await assertEditor(tx, actorId);
    let sort = input.sort;
    if (sort === undefined) {
      const [last] = await tx.select({ sort: max(sponsors.sort) }).from(sponsors);
      sort = last?.sort === null || last?.sort === undefined ? 0 : last.sort + 1;
    }
    const [res] = await tx
      .insert(sponsors)
      .values({ ...input, sort })
      .$returningId();
    const created = await rowById(tx, res!.id);
    await writeLog(tx, {
      actorId,
      action: 'sponsors.create',
      targetType: 'sponsor',
      targetId: created.id,
      meta: { name: created.name, after: snapshot(created) },
    });
    return created;
  });
  await invalidate(deps);
  return toAdminDto(row);
}

/** `PATCH /api/admin/sponsors/:id` (адмін+): логотип перевіряється, лише якщо змінився. */
export async function patchSponsor(
  deps: Deps,
  actorId: number,
  id: number,
  body: unknown,
): Promise<AdminSponsorDto> {
  const patch = adminSponsorPatchSchema.parse(body ?? {});
  await assertEditor(deps.db, actorId);
  const [current] = await deps.db.select().from(sponsors).where(eq(sponsors.id, id));
  if (!current) throw new AppError(404, 'NOT_FOUND');
  if (patch.websiteUrl != null) assertWebsiteUrl(patch.websiteUrl);
  // Незмінене посилання вже перевірене під час збереження.
  if (patch.logoUrl !== undefined && patch.logoUrl !== current.logoUrl) {
    await assertImageUrl(deps, 'logoUrl', patch.logoUrl);
  }
  const row = await deps.db.transaction(async (tx) => {
    await assertEditor(tx, actorId);
    const prev = await lockedRow(tx, id);
    await tx.update(sponsors).set(patch).where(eq(sponsors.id, id));
    const next = await rowById(tx, id);
    await writeLog(tx, {
      actorId,
      action: 'sponsors.update',
      targetType: 'sponsor',
      targetId: id,
      meta: { name: next.name, before: snapshot(prev), after: snapshot(next) },
    });
    return next;
  });
  await invalidate(deps);
  return toAdminDto(row);
}

/** `POST /api/admin/sponsors/:id/publish|unpublish` (адмін+); повтор — без змін і запису. */
export async function setSponsorStatus(
  deps: Pick<AppDeps, 'db' | 'redis'>,
  actorId: number,
  id: number,
  status: SponsorRow['status'],
): Promise<AdminSponsorDto> {
  const { row, changed } = await deps.db.transaction(async (tx) => {
    await assertEditor(tx, actorId);
    const prev = await lockedRow(tx, id);
    if (prev.status === status) return { row: prev, changed: false };
    await tx.update(sponsors).set({ status }).where(eq(sponsors.id, id));
    await writeLog(tx, {
      actorId,
      action: status === 'published' ? 'sponsors.publish' : 'sponsors.unpublish',
      targetType: 'sponsor',
      targetId: id,
      meta: { name: prev.name, from: prev.status, to: status },
    });
    return { row: await rowById(tx, id), changed: true };
  });
  if (changed) await invalidate(deps);
  return toAdminDto(row);
}

/**
 * `POST /api/admin/sponsors/:id/move` (адмін+): на одну позицію в повному списку (з чернетками);
 * порядок перенумеровується 0…n-1. Край списку — без змін і запису. Відповідь — увесь список.
 */
export async function moveSponsor(
  deps: Pick<AppDeps, 'db' | 'redis'>,
  actorId: number,
  id: number,
  body: unknown,
): Promise<{ items: AdminSponsorDto[] }> {
  const { direction } = adminSponsorMoveSchema.parse(body ?? {});
  const { rows, changed } = await deps.db.transaction(async (tx) => {
    await assertEditor(tx, actorId);
    const all = await tx
      .select()
      .from(sponsors)
      .orderBy(...ORDER)
      .for('update');
    const from = all.findIndex((s) => s.id === id);
    if (from < 0) throw new AppError(404, 'NOT_FOUND');
    const to = direction === 'up' ? from - 1 : from + 1;
    if (to < 0 || to >= all.length) return { rows: all, changed: false };
    const moved = all[from]!;
    all[from] = all[to]!;
    all[to] = moved;
    for (const [i, s] of all.entries()) {
      if (s.sort !== i) await tx.update(sponsors).set({ sort: i }).where(eq(sponsors.id, s.id));
    }
    await writeLog(tx, {
      actorId,
      action: 'sponsors.move',
      targetType: 'sponsor',
      targetId: id,
      meta: { name: moved.name, direction, from, to },
    });
    return {
      rows: await tx
        .select()
        .from(sponsors)
        .orderBy(...ORDER),
      changed: true,
    };
  });
  if (changed) await invalidate(deps);
  return { items: rows.map(toAdminDto) };
}

/** `DELETE /api/admin/sponsors/:id` (адмін+): у журналі лишається знімок полів. */
export async function deleteSponsor(
  deps: Pick<AppDeps, 'db' | 'redis'>,
  actorId: number,
  id: number,
): Promise<void> {
  await deps.db.transaction(async (tx) => {
    await assertEditor(tx, actorId);
    const prev = await lockedRow(tx, id);
    await tx.delete(sponsors).where(eq(sponsors.id, id));
    await writeLog(tx, {
      actorId,
      action: 'sponsors.delete',
      targetType: 'sponsor',
      targetId: id,
      meta: { name: prev.name, before: snapshot(prev) },
    });
  });
  await invalidate(deps);
}
