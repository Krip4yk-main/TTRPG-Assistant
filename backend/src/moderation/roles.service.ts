import {
  and,
  asc,
  count,
  desc,
  eq,
  exists,
  gt,
  inArray,
  isNotNull,
  isNull,
  like,
  lt,
  ne,
  not,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import {
  adminUsersQuerySchema,
  myRequestsPageQuerySchema,
  ownerTransferSchema,
  roleChangeSchema,
  type AdminPageDto,
  type AdminUserDto,
  type AdminUserListItemDto,
  type AdminUserRoleFilter,
  type AdminUserSort,
  type AdminUserStateFilter,
  type AdminUsersPageDto,
  type ComplaintDto,
} from '@nri/shared';
import type { AppDeps } from '../app.js';
import { evictUserSessionCache } from '../auth/session.service.js';
import { authIdentities, notifications, sanctions, users } from '../db/schema/index.js';
import { escapeLike } from '../db/like.js';
import { AppError } from '../http/errors.js';
import { complaintsAboutUser, complaintVisibleTo, type StaffViewer } from './complaints.service.js';
import { leaveNotesOf } from './leave-notes.js';
import { writeLog } from './log.js';
import { resetWipeNotices } from './ban-wipe.notice.js';
import { assertCan, assertCanActOn, ROLE_RANK, type Role } from './permissions.js';
import { activeSanctionEnds, sanctionActiveError } from './sanctions.enforce.js';
import { runAfterCommit, sanctionDto } from './sanctions.service.js';

type Deps = Pick<AppDeps, 'db' | 'redis' | 'env'> & Partial<Pick<AppDeps, 'realtime'>>;
type DbLike = Pick<AppDeps['db'], 'select'>;

// ---------- персонал ⇒ Telegram (План 20) ----------

/** SQL-умова «у користувача (колонка `userIdCol`) прив'язаний Telegram». */
export function telegramLinked(db: DbLike, userIdCol: typeof users.id) {
  return exists(
    db
      .select({ x: sql`1` })
      .from(authIdentities)
      .where(and(eq(authIdentities.userId, userIdCol), eq(authIdentities.provider, 'telegram'))),
  );
}

/**
 * Чи прив'язаний Telegram. У транзакції зміни ролі — після X-локу рядка `users` цілі: відв'язка
 * (`unlinkIdentity`) блокує той самий рядок, тож роль і Telegram не розходяться.
 */
export async function hasTelegram(db: DbLike, userId: number): Promise<boolean> {
  const [row] = await db
    .select({ id: authIdentities.id })
    .from(authIdentities)
    .where(and(eq(authIdentities.userId, userId), eq(authIdentities.provider, 'telegram')))
    .limit(1)
    .for('share');
  return row !== undefined;
}

// ---------- пошук і картка ----------

const roleFilter = (role: AdminUserRoleFilter | undefined): SQL | undefined =>
  role === undefined ? undefined : role === 'staff' ? ne(users.role, 'user') : eq(users.role, role);

const stateFilter = (state: AdminUserStateFilter | undefined): SQL | undefined => {
  if (state === 'active') return and(eq(users.status, 'active'), eq(users.isBanned, false));
  if (state === 'banned') return eq(users.isBanned, true);
  return state === 'deleted' ? eq(users.status, 'deleted') : undefined;
};

/** Порядок списку; без ніку (видалені) за ніком — у кінці, за id. */
const userOrder: Record<AdminUserSort, SQL[]> = {
  oldest: [asc(users.createdAt), asc(users.id)],
  newest: [desc(users.createdAt), desc(users.id)],
  nickname: [asc(isNull(users.nickname)), asc(users.nickname), asc(users.id)],
  nickname_desc: [asc(isNull(users.nickname)), desc(users.nickname), asc(users.id)],
};

/** Умова «після рядка `cursor`» у цьому порядку; за тим, що в ньому зараз. */
async function afterCursor(
  db: DbLike,
  sort: AdminUserSort,
  cursor: number | undefined,
): Promise<SQL | undefined> {
  if (cursor === undefined) return undefined;
  const [row] = await db
    .select({ nickname: users.nickname, createdAt: users.createdAt })
    .from(users)
    .where(eq(users.id, cursor));
  if (!row) throw new AppError(400, 'VALIDATION');
  if (sort === 'oldest' || sort === 'newest') {
    const after = sort === 'oldest' ? gt : lt;
    return or(
      after(users.createdAt, row.createdAt),
      and(eq(users.createdAt, row.createdAt), after(users.id, cursor)),
    );
  }
  if (row.nickname === null) return and(isNull(users.nickname), gt(users.id, cursor));
  const next = sort === 'nickname' ? gt : lt;
  return or(next(users.nickname, row.nickname), isNull(users.nickname));
}

/**
 * `GET /api/admin/users` (модератор+): за точним `publicId` або частиною ніку (без регістру), з
 * фільтрами ролі, стану й Telegram, без незавершених реєстрацій (`cursor` — id останнього рядка).
 * Фільтри — лише за тим, що й так видно в рядку.
 */
export async function searchUsers(
  deps: Pick<AppDeps, 'db'>,
  viewer: StaffViewer,
  query: unknown,
): Promise<AdminUsersPageDto> {
  assertCan(viewer.role, 'complaints.review');
  const { q, role, state, telegram, sort, cursor, limit } = adminUsersQuerySchema.parse(query);
  const linked = telegramLinked(deps.db, users.id);
  const matches = and(
    ne(users.status, 'pending'),
    q
      ? or(
          eq(users.publicId, q),
          and(isNotNull(users.nickname), like(users.nickname, `%${escapeLike(q)}%`)),
        )
      : undefined,
    roleFilter(role),
    stateFilter(state),
    // Способи входу видаленого приховані: ні «з Telegram», ні «без» його не називають.
    telegram && and(ne(users.status, 'deleted'), telegram === 'yes' ? linked : not(linked)),
  );
  const rows = await deps.db
    .select({
      id: users.id,
      publicId: users.publicId,
      nickname: users.nickname,
      avatarUrl: users.avatarUrl,
      role: users.role,
      status: users.status,
      isBanned: users.isBanned,
      hasTelegram: linked,
      createdAt: users.createdAt,
    })
    .from(users)
    .where(and(matches, await afterCursor(deps.db, sort, cursor)))
    .orderBy(...userOrder[sort])
    .limit(limit + 1);
  const total =
    cursor === undefined
      ? (await deps.db.select({ n: count() }).from(users).where(matches))[0]!.n
      : undefined;
  const page = rows.slice(0, limit);
  return {
    items: page.map((r) => ({
      publicId: r.publicId,
      nickname: r.nickname,
      avatarUrl: r.avatarUrl,
      role: r.role,
      status: r.status as AdminUserListItemDto['status'],
      isBanned: r.isBanned,
      // MySQL віддає EXISTS числом 0/1. Способи входу видаленого приховані, як у стертого.
      hasTelegram: r.status !== 'deleted' && Boolean(Number(r.hasTelegram)),
      createdAt: r.createdAt.toISOString(),
    })),
    nextCursor: rows.length > limit ? page[page.length - 1]!.id : null,
    ...(total === undefined ? {} : { total }),
  };
}

/**
 * `GET /api/admin/users/:publicId` (модератор+): роль, санкції (новіші першими; лише людей
 * видимої переглядачу ролі), скарги на людину (видимі ролі переглядача; скаржники — лише для
 * адміна/власника), пояснення для адміністрації при виходах з ігор (`leaveNotesOf`).
 */
export async function adminUserCard(
  deps: Pick<AppDeps, 'db'>,
  viewer: StaffViewer,
  publicId: string,
): Promise<AdminUserDto> {
  assertCan(viewer.role, 'complaints.review');
  const [u] = await deps.db.select().from(users).where(eq(users.publicId, publicId));
  if (!u || u.status === 'pending') throw new AppError(404, 'NOT_FOUND');
  // Санкції — за тим самим правилом рангу, що й скарги/апеляції: модератор не бачить санкцій
  // модераторів і адмінів, адмін — адмінів (власник — усі).
  const visible = complaintVisibleTo(viewer.role, u.role);
  const ids = visible
    ? await deps.db
        .select({ id: sanctions.id })
        .from(sanctions)
        .where(eq(sanctions.userId, u.id))
        .orderBy(desc(sanctions.startsAt), desc(sanctions.id))
    : [];
  const now = new Date();
  const about = await complaintsAboutUser(deps.db, viewer, u.id);
  const list = [];
  for (const { id } of ids) list.push(await sanctionDto(deps.db, id, now));
  return {
    publicId: u.publicId,
    nickname: u.nickname,
    avatarUrl: u.avatarUrl,
    role: u.role,
    status: u.status,
    isBanned: u.isBanned,
    hasTelegram: u.status !== 'deleted' && (await hasTelegram(deps.db, u.id)),
    createdAt: u.createdAt.toISOString(),
    sanctions: list,
    complaints: about.items,
    ...(about.next !== null ? { complaintsMore: about.next } : {}),
    leaveNotes: visible ? await leaveNotesOf(deps.db, viewer, u.id) : [],
  };
}

/** Наступна сторінка скарг на людину в картці користувача (План 77). */
export async function adminUserComplaints(
  deps: Pick<AppDeps, 'db'>,
  viewer: StaffViewer,
  publicId: string,
  query: unknown,
): Promise<AdminPageDto<ComplaintDto>> {
  assertCan(viewer.role, 'complaints.review');
  const { before } = myRequestsPageQuerySchema.parse(query);
  const [u] = await deps.db.select().from(users).where(eq(users.publicId, publicId));
  if (!u || u.status === 'pending') throw new AppError(404, 'NOT_FOUND');
  const page = await complaintsAboutUser(deps.db, viewer, u.id, before);
  return { items: page.items, nextCursor: page.next };
}

// ---------- ролі ----------

/**
 * `PUT /api/admin/users/:publicId/role {role}`. Роль діяча — з БД у транзакції. Матриця:
 * призначити/зняти модератора — адмін+ (`roles.moderator`), адміна — лише власник
 * (`roles.admin`); ціль — лише з нижчою роллю (`assertCanActOn`: себе, рівного чи вищого не
 * можна; власника — лише передачею). Та сама роль — без змін і без журналу. Після коміту —
 * скидання кешу сесій цілі: нова роль діє з наступного запиту. Призначити модератора чи адміна
 * можна лише цілі з прив'язаним Telegram — інакше 409 `TELEGRAM_REQUIRED` (План 20). Забаненого
 * підвищити не можна — 409 `SANCTION_ACTIVE`; зміна ролі скидає попередження про стирання (План 38).
 */
export async function changeRole(
  deps: Deps,
  actorId: number,
  publicId: string,
  body: unknown,
): Promise<AdminUserDto> {
  const { role: next } = roleChangeSchema.parse(body);
  const [peek] = await deps.db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.publicId, publicId));
  if (!peek) throw new AppError(404, 'NOT_FOUND');
  const { targetId, changed } = await deps.db.transaction(async (tx) => {
    // Діяч (S) і ціль (X) — у порядку id: дві зустрічні зміни ролей не зациклюються, а роль
    // діяча не зміниться до коміту.
    const rows = new Map<number, { role: Role; status: string; isBanned: boolean }>();
    for (const id of [...new Set([actorId, peek.id])].sort((a, b) => a - b)) {
      const [row] = await tx
        .select({ role: users.role, status: users.status, isBanned: users.isBanned })
        .from(users)
        .where(eq(users.id, id))
        .for(id === peek.id ? 'update' : 'share');
      if (row) rows.set(id, row);
    }
    const actor = rows.get(actorId);
    if (!actor || actor.status !== 'active' || actor.isBanned) {
      throw new AppError(403, 'MODERATION_FORBIDDEN');
    }
    const role = actor.role;
    // Право хоча б на модераторів — інакше 403 ще до перевірки цілі.
    assertCan(role, 'roles.moderator');
    const found = rows.get(peek.id);
    const t = found && { id: peek.id, ...found };
    if (!t || t.status !== 'active') throw new AppError(404, 'NOT_FOUND');
    assertCanActOn(role, t.role);
    if (next === 'admin' || t.role === 'admin') assertCan(role, 'roles.admin');
    if (t.role === next) return { targetId: t.id, changed: false };
    // Забаненого не підвищують: спершу зняти бан.
    if (t.isBanned && ROLE_RANK[next] > ROLE_RANK[t.role]) {
      throw sanctionActiveError(
        'global_ban',
        (await activeSanctionEnds(tx, t.id)).get('global_ban') ?? null,
      );
    }
    // Персонал — лише з Telegram (План 20); зняти роль (→ user) можна завжди.
    if (next !== 'user' && !(await hasTelegram(tx, t.id))) {
      throw new AppError(409, 'TELEGRAM_REQUIRED');
    }
    await tx.update(users).set({ role: next }).where(eq(users.id, t.id));
    // Строк стирання за баном — лише від попередження, даного вже в новій ролі.
    await resetWipeNotices(tx, t.id);
    // Роль знято — нагадування «прив'яжіть Telegram» більше не актуальне.
    if (next === 'user') {
      await tx
        .update(notifications)
        .set({ readAt: new Date() })
        .where(
          and(
            eq(notifications.userId, t.id),
            eq(notifications.type, 'staff.telegram_required'),
            isNull(notifications.readAt),
          ),
        );
    }
    await writeLog(tx, {
      actorId,
      action: 'role.change',
      targetType: 'user',
      targetId: t.id,
      meta: { from: t.role, to: next },
    });
    return { targetId: t.id, changed: true };
  });
  if (changed) await runAfterCommit('role', () => evictUserSessionCache(deps, targetId));
  return adminUserCard(deps, { userId: actorId, role: await currentRole(deps, actorId) }, publicId);
}

async function currentRole(deps: Pick<AppDeps, 'db'>, userId: number): Promise<Role> {
  const [u] = await deps.db.select({ role: users.role }).from(users).where(eq(users.id, userId));
  return u?.role ?? 'user';
}

const sameNickname = (a: string, b: string | null) =>
  b !== null && a.trim().toLocaleLowerCase('uk') === b.toLocaleLowerCase('uk');

/**
 * `POST /api/admin/owner/transfer {toPublicId, confirmNickname}` (лише власник, роль — з БД).
 * Ціль — чинний адмін (активний, не забанений), нік підтверджено (без регістру); інакше 400
 * `OWNER_TRANSFER_INVALID` (`details.reason`: `NOT_ADMIN` | `NICKNAME_MISMATCH`). Ціль стає
 * власником, колишній власник — адміном (і далі може видалити акаунт). Обидва рядки — під
 * X-локом у порядку id. Ціль без прив'язаного Telegram — 409 `TELEGRAM_REQUIRED` (План 20).
 * Журнал `owner.transfer`; після коміту — скидання кешу сесій обох.
 */
export async function transferOwner(
  deps: Deps,
  actorId: number,
  body: unknown,
): Promise<AdminUserDto> {
  const { toPublicId, confirmNickname } = ownerTransferSchema.parse(body);
  const [peek] = await deps.db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.publicId, toPublicId));
  const targetId = await deps.db.transaction(async (tx) => {
    const lockIds = [actorId, ...(peek && peek.id !== actorId ? [peek.id] : [])];
    const locked = await tx
      .select({
        id: users.id,
        role: users.role,
        status: users.status,
        isBanned: users.isBanned,
        nickname: users.nickname,
        publicId: users.publicId,
      })
      .from(users)
      .where(inArray(users.id, lockIds))
      .orderBy(asc(users.id))
      .for('update');
    const actor = locked.find((u) => u.id === actorId);
    if (!actor || actor.status !== 'active' || actor.isBanned) {
      throw new AppError(403, 'MODERATION_FORBIDDEN');
    }
    assertCan(actor.role, 'owner.transfer');
    const t = locked.find((u) => u.id !== actorId && u.publicId === toPublicId);
    if (!t || t.role !== 'admin' || t.status !== 'active' || t.isBanned) {
      throw new AppError(400, 'OWNER_TRANSFER_INVALID', { reason: 'NOT_ADMIN' });
    }
    if (!sameNickname(confirmNickname, t.nickname)) {
      throw new AppError(400, 'OWNER_TRANSFER_INVALID', { reason: 'NICKNAME_MISMATCH' });
    }
    // Новий власник — лише з Telegram (План 20; адмін без нього — дані до цього правила).
    if (!(await hasTelegram(tx, t.id))) throw new AppError(409, 'TELEGRAM_REQUIRED');
    await tx.update(users).set({ role: 'owner' }).where(eq(users.id, t.id));
    await tx.update(users).set({ role: 'admin' }).where(eq(users.id, actorId));
    await writeLog(tx, {
      actorId,
      action: 'owner.transfer',
      targetType: 'user',
      targetId: t.id,
      meta: { fromUserId: actorId },
    });
    return t.id;
  });
  await runAfterCommit('owner-transfer', async () => {
    await evictUserSessionCache(deps, targetId);
    await evictUserSessionCache(deps, actorId);
  });
  return adminUserCard(deps, { userId: actorId, role: 'admin' }, toPublicId);
}
