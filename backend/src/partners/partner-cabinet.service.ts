import { and, asc, count, eq, inArray, or } from 'drizzle-orm';
import {
  PARTNER_TEAM_MAX,
  isPartnershipLive,
  partnerProfileSchema,
  partnerTeamAddSchema,
  partnerTeamPatchSchema,
  type CabinetPartnerDto,
  type PartnerCabinetDto,
  type PartnershipType,
} from '@nri/shared';
import type { AppDeps } from '../app.js';
import type { Tx } from '../applications/applications.rules.js';
import type { Db } from '../db/client.js';
import { partnerMembers, partners, partnerships, users } from '../db/schema/index.js';
import { AppError } from '../http/errors.js';
import { assertImageUrl } from '../http/image-url.js';
import { notifyStaff } from '../moderation/guest-reports.js';
import { writeLog } from '../moderation/log.js';
import { emitNotificationsNew } from '../notifications/notifications.service.js';
import { findUserByHandle, partnerRole } from './clubs.service.js';
import {
  createPartnerItem,
  deletePartnerItem,
  loadAdminItems,
  patchPartnerItem,
} from './partner-items.service.js';
import {
  assertWebsiteUrl,
  invalidatePartners,
  liveWhere,
  partnerById,
  todayKyiv,
} from './partners.service.js';

type DbLike = Db | Tx;
type Deps = Pick<AppDeps, 'db' | 'redis' | 'env' | 'realtime' | 'imageUrlChecker'>;

const invalid = (reason: string, field?: string): AppError =>
  new AppError(400, 'VALIDATION', { reason, ...(field ? { field } : {}) });

/** Є хоч один партнер, де людина власник чи координатор: «Кабінет партнера» в меню. */
export async function hasPartnerCabinet(db: DbLike, userId: number): Promise<boolean> {
  const [owned] = await db
    .select({ id: partners.id })
    .from(partners)
    .where(eq(partners.ownerUserId, userId))
    .limit(1);
  if (owned) return true;
  const [member] = await db
    .select({ id: partnerMembers.partnerId })
    .from(partnerMembers)
    .where(eq(partnerMembers.userId, userId))
    .limit(1);
  return !!member;
}

async function cabinetDto(
  db: DbLike,
  userId: number,
  partnerIds: number[] | null,
  now: Date,
): Promise<CabinetPartnerDto[]> {
  const memberRows = await db
    .select()
    .from(partnerMembers)
    .where(eq(partnerMembers.userId, userId));
  const memberOf = new Map(memberRows.map((m) => [m.partnerId, m]));
  const rows = await db
    .select()
    .from(partners)
    .where(
      and(
        or(
          eq(partners.ownerUserId, userId),
          memberRows.length
            ? inArray(
                partners.id,
                memberRows.map((m) => m.partnerId),
              )
            : undefined,
        ),
        partnerIds ? inArray(partners.id, partnerIds) : undefined,
      ),
    )
    .orderBy(asc(partners.name), asc(partners.id));
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const ships = await db.select().from(partnerships).where(inArray(partnerships.partnerId, ids));
  const today = todayKyiv(now);
  const team = await db
    .select({
      partnerId: partnerMembers.partnerId,
      publicId: users.publicId,
      nickname: users.nickname,
      canEditProfile: partnerMembers.canEditProfile,
    })
    .from(partnerMembers)
    .innerJoin(users, eq(users.id, partnerMembers.userId))
    .where(inArray(partnerMembers.partnerId, ids))
    .orderBy(asc(partnerMembers.createdAt));
  const items = await loadAdminItems(db, ids, now);
  return rows.map((p) => {
    const owner = p.ownerUserId === userId;
    const m = memberOf.get(p.id);
    const liveTypes = [
      ...new Set(
        ships
          .filter((s) => s.partnerId === p.id && isPartnershipLive(s, today))
          .map((s) => s.type as PartnershipType),
      ),
    ];
    return {
      id: p.id,
      name: p.name,
      kind: p.kind,
      city: p.city,
      description: p.description,
      logoUrl: p.logoUrl,
      websiteUrl: p.websiteUrl,
      contacts: p.contacts,
      verified: p.verifiedAt !== null,
      role: owner ? 'owner' : 'coordinator',
      canEditProfile: owner || (m?.canEditProfile ?? false),
      liveTypes,
      team: owner
        ? team
            .filter((t) => t.partnerId === p.id)
            .map(({ publicId, nickname, canEditProfile }) => ({
              publicId,
              nickname,
              canEditProfile,
            }))
        : [],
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
    };
  });
}

/** `GET /api/partner-cabinet`: партнери, де людина власник чи координатор. */
export async function getPartnerCabinet(
  deps: Pick<AppDeps, 'db'>,
  userId: number,
  now: Date = new Date(),
): Promise<PartnerCabinetDto> {
  return { items: await cabinetDto(deps.db, userId, null, now) };
}

async function one(db: DbLike, userId: number, partnerId: number, now: Date) {
  const [dto] = await cabinetDto(db, userId, [partnerId], now);
  if (!dto) throw new AppError(404, 'NOT_FOUND');
  return dto;
}

/** Профіль і товари — власник чи координатор із правом; чужий — 404, без права — 403. */
async function assertProfileEditor(db: DbLike, partnerId: number, userId: number) {
  const r = await partnerRole(db, partnerId, userId);
  if (!r) throw new AppError(404, 'NOT_FOUND');
  if (!r.canEditProfile) throw new AppError(403, 'FORBIDDEN');
}

async function assertOwner(db: DbLike, partnerId: number, userId: number) {
  const r = await partnerRole(db, partnerId, userId);
  if (!r) throw new AppError(404, 'NOT_FOUND');
  if (r.role !== 'owner') throw new AppError(403, 'FORBIDDEN');
}

/**
 * `PUT /api/partner-cabinet/:id/profile`: опис, місто, логотип, сайт — одразу на сайті, у журнал,
 * адміністрації — сповіщення (щоб за потреби поправити).
 */
export async function savePartnerProfile(
  deps: Deps,
  userId: number,
  partnerId: number,
  body: unknown,
  now: Date = new Date(),
): Promise<CabinetPartnerDto> {
  const input = partnerProfileSchema.parse(body ?? {});
  await assertProfileEditor(deps.db, partnerId, userId);
  const current = await partnerById(deps.db, partnerId);
  if (input.websiteUrl !== null) assertWebsiteUrl(input.websiteUrl);
  if (input.logoUrl !== null && input.logoUrl !== current.logoUrl) {
    await assertImageUrl(deps, 'logoUrl', input.logoUrl);
  }
  const notes = await deps.db.transaction(async (tx) => {
    await assertProfileEditor(tx, partnerId, userId);
    const prev = await partnerById(tx, partnerId, true);
    await tx.update(partners).set(input).where(eq(partners.id, partnerId));
    const after = { ...prev, ...input };
    const changed = (['description', 'city', 'logoUrl', 'websiteUrl', 'contacts'] as const).filter(
      (k) => prev[k] !== after[k],
    );
    if (changed.length === 0) return [];
    await writeLog(tx, {
      actorId: userId,
      action: 'partners.self_update',
      targetType: 'partner',
      targetId: partnerId,
      meta: {
        name: prev.name,
        before: Object.fromEntries(changed.map((k) => [k, prev[k]])),
        after: Object.fromEntries(changed.map((k) => [k, after[k]])),
      },
    });
    return notifyStaff(deps, tx, ['admin', 'owner'], {
      type: 'partner.profile_updated',
      params: { partnerName: prev.name },
    });
  });
  emitNotificationsNew(deps, notes);
  await invalidatePartners(deps, now);
  return one(deps.db, userId, partnerId, now);
}

/** `POST /api/partner-cabinet/:id/team` (власник): до 5 координаторів. */
export async function addTeamMember(
  deps: Pick<AppDeps, 'db'>,
  userId: number,
  partnerId: number,
  body: unknown,
  now: Date = new Date(),
): Promise<CabinetPartnerDto> {
  const input = partnerTeamAddSchema.parse(body ?? {});
  await deps.db.transaction(
    async (tx) => {
      await partnerById(tx, partnerId, true);
      await assertOwner(tx, partnerId, userId);
      const user = await findUserByHandle(tx, input.handle);
      if (!user) throw invalid('user_not_found', 'handle');
      if (user.id === userId) throw invalid('self', 'handle');
      const [n] = await tx
        .select({ n: count() })
        .from(partnerMembers)
        .where(eq(partnerMembers.partnerId, partnerId));
      if ((n?.n ?? 0) >= PARTNER_TEAM_MAX) throw invalid('too_many');
      await tx
        .insert(partnerMembers)
        .values({ partnerId, userId: user.id, canEditProfile: input.canEditProfile })
        .onDuplicateKeyUpdate({ set: { canEditProfile: input.canEditProfile } });
    },
    { isolationLevel: 'read committed' },
  );
  return one(deps.db, userId, partnerId, now);
}

async function memberId(db: DbLike, partnerId: number, publicId: string): Promise<number> {
  const [m] = await db
    .select({ id: users.id })
    .from(partnerMembers)
    .innerJoin(users, eq(users.id, partnerMembers.userId))
    .where(and(eq(partnerMembers.partnerId, partnerId), eq(users.publicId, publicId)));
  if (!m) throw new AppError(404, 'NOT_FOUND');
  return m.id;
}

/** `PATCH /api/partner-cabinet/:id/team/:publicId` (власник): право на профіль і товари. */
export async function patchTeamMember(
  deps: Pick<AppDeps, 'db'>,
  userId: number,
  partnerId: number,
  publicId: string,
  body: unknown,
  now: Date = new Date(),
): Promise<CabinetPartnerDto> {
  const { canEditProfile } = partnerTeamPatchSchema.parse(body ?? {});
  await assertOwner(deps.db, partnerId, userId);
  const id = await memberId(deps.db, partnerId, publicId);
  await deps.db
    .update(partnerMembers)
    .set({ canEditProfile })
    .where(and(eq(partnerMembers.partnerId, partnerId), eq(partnerMembers.userId, id)));
  return one(deps.db, userId, partnerId, now);
}

/**
 * `DELETE /api/partner-cabinet/:id/team/:publicId`: власник прибирає координатора, координатор
 * може вийти сам. Після виходу кабінету цього партнера в людини немає (`null`).
 */
export async function removeTeamMember(
  deps: Pick<AppDeps, 'db'>,
  userId: number,
  partnerId: number,
  publicId: string,
  now: Date = new Date(),
): Promise<CabinetPartnerDto | null> {
  const role = await partnerRole(deps.db, partnerId, userId);
  if (!role) throw new AppError(404, 'NOT_FOUND');
  const id = await memberId(deps.db, partnerId, publicId);
  if (role.role !== 'owner' && id !== userId) throw new AppError(403, 'FORBIDDEN');
  await deps.db
    .delete(partnerMembers)
    .where(and(eq(partnerMembers.partnerId, partnerId), eq(partnerMembers.userId, id)));
  return id === userId ? null : one(deps.db, userId, partnerId, now);
}

const cabinetLoader =
  (userId: number) =>
  (db: Db, partnerId: number, now: Date): Promise<CabinetPartnerDto> =>
    one(db, userId, partnerId, now);

/** Адміністрації — сповіщення про зміну товарів (посилання йдуть гравцям через «Перейти»). */
async function notifyItemsChanged(deps: Deps, partnerId: number): Promise<void> {
  const notes = await deps.db.transaction(async (tx) => {
    const p = await partnerById(tx, partnerId);
    return notifyStaff(deps, tx, ['admin', 'owner'], {
      type: 'partner.profile_updated',
      params: { partnerName: p.name },
    });
  });
  emitNotificationsNew(deps, notes);
}

/** Товари крамниці з кабінету (власник чи координатор із правом; новий — лише при живій «Що потрібно для гри»). */
export async function createCabinetItem(
  deps: Deps,
  userId: number,
  partnerId: number,
  body: unknown,
): Promise<CabinetPartnerDto> {
  const dto = await createPartnerItem(
    deps,
    userId,
    partnerId,
    body,
    cabinetLoader(userId),
    new Date(),
    async (tx, pid) => {
      await assertProfileEditor(tx, pid, userId);
      const [live] = await tx
        .select({ id: partnerships.id })
        .from(partnerships)
        .where(and(eq(partnerships.partnerId, pid), liveWhere('shop_kit', todayKyiv())))
        .limit(1);
      if (!live) throw invalid('shop_kit_not_live');
    },
  );
  await notifyItemsChanged(deps, partnerId);
  return dto;
}

export async function patchCabinetItem(
  deps: Deps,
  userId: number,
  itemId: number,
  body: unknown,
): Promise<CabinetPartnerDto> {
  const dto = await patchPartnerItem(
    deps,
    userId,
    itemId,
    body,
    cabinetLoader(userId),
    new Date(),
    (tx, pid) => assertProfileEditor(tx, pid, userId),
  );
  await notifyItemsChanged(deps, dto.id);
  return dto;
}

export async function deleteCabinetItem(
  deps: Deps,
  userId: number,
  itemId: number,
): Promise<CabinetPartnerDto> {
  const dto = await deletePartnerItem(
    deps,
    userId,
    itemId,
    cabinetLoader(userId),
    new Date(),
    (tx, pid) => assertProfileEditor(tx, pid, userId),
  );
  await notifyItemsChanged(deps, dto.id);
  return dto;
}
