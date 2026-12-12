import { and, count, desc, eq, inArray, isNull } from 'drizzle-orm';
import {
  ACHIEVEMENTS,
  ACHIEVEMENT_FRAMES,
  ACHIEVEMENT_PINS_MAX,
  achievementDef,
  achievementRevokeSchema,
  achievementSettingsSchema,
  shownAchievements,
  toZoned,
  type AchievementDto,
  type AdminAchievementDto,
  type MyAchievementsDto,
  type ProfileAchievementsDto,
  type UserAchievementsDto,
} from '@nri/shared';
import type { AppDeps } from '../app.js';
import type { Db } from '../db/client.js';
import { achievementSettings, userAchievements, users } from '../db/schema/index.js';
import type { Viewer } from '../games/games.visibility.js';
import { AppError } from '../http/errors.js';
import { writeLog } from '../moderation/log.js';
import { assertCan, assertCanActOn, type Role } from '../moderation/permissions.js';
import { actorRole } from '../moderation/sanctions.service.js';
import { assertLiveUser } from '../users/live-account.js';
import { loadFacts } from './facts.js';
import { limitedTaken } from './pioneers.js';
import { evaluate } from './rules.js';

type ReadDeps = Pick<AppDeps, 'db' | 'redis'>;

const RARITY_KEY = 'achievements:rarity';
const RARITY_TTL_SEC = 3600;
const PROGRESS_TTL_SEC = 600;
/** Менше людей із хоч однією зарахованою сесією — рідкість не показуємо. */
export const RARITY_MIN_PEOPLE = 20;

/** Ключ → відсоток людей, що мають ачівку (серед тих, хто хоч раз грав чи проводив). */
async function rarity(deps: ReadDeps): Promise<Record<string, number>> {
  const cached = await deps.redis.get(RARITY_KEY).catch(() => null);
  if (cached) return JSON.parse(cached) as Record<string, number>;
  const live = and(
    isNull(userAchievements.revokedAt),
    eq(users.status, 'active'),
    eq(users.isBanned, false),
  );
  const base = deps.db
    .selectDistinct({ id: userAchievements.userId })
    .from(userAchievements)
    .innerJoin(users, eq(users.id, userAchievements.userId))
    .where(and(live, inArray(userAchievements.key, ['first_session', 'gm_first'])))
    .as('base');
  const [perKey, [people]] = await Promise.all([
    deps.db
      .select({ key: userAchievements.key, n: count() })
      .from(userAchievements)
      .innerJoin(base, eq(base.id, userAchievements.userId))
      .where(isNull(userAchievements.revokedAt))
      .groupBy(userAchievements.key),
    deps.db.select({ n: count() }).from(base),
  ]);
  const total = people?.n ?? 0;
  const out: Record<string, number> = {};
  if (total >= RARITY_MIN_PEOPLE) {
    for (const r of perKey) out[r.key] = Math.min(100, Math.round((r.n / total) * 1000) / 10);
  }
  await deps.redis.set(RARITY_KEY, JSON.stringify(out), 'EX', RARITY_TTL_SEC).catch(() => null);
  return out;
}

interface SettingsRow {
  visible: boolean;
  pins: string[];
  frame: string | null;
}

async function loadSettings(db: Db, userId: number): Promise<SettingsRow> {
  const [s] = await db
    .select()
    .from(achievementSettings)
    .where(eq(achievementSettings.userId, userId));
  return s ?? { visible: true, pins: [], frame: null };
}

/**
 * Здобуті й не відкликані, новіші першими; з групи — найвищий ступінь. Іншим (`own` — ні) — лише
 * день у поясі людини, а для років — без дати: точний час видав би дату реєстрації чи сесію, яку
 * прибрано з профілю.
 */
async function loadEarned(deps: ReadDeps, userId: number, own: boolean): Promise<AchievementDto[]> {
  const [u] = own
    ? []
    : await deps.db.select({ tz: users.timezone }).from(users).where(eq(users.id, userId));
  const shownAt = (key: string, at: Date) => {
    if (own) return { earnedAt: at.toISOString() };
    if (achievementDef(key)?.group) return {};
    const z = toZoned(at, u?.tz ?? 'UTC');
    return { earnedAt: new Date(Date.UTC(z.year, z.month - 1, z.day, 12)).toISOString() };
  };
  const [rows, rare] = await Promise.all([
    deps.db
      .select({ key: userAchievements.key, earnedAt: userAchievements.earnedAt })
      .from(userAchievements)
      .where(and(eq(userAchievements.userId, userId), isNull(userAchievements.revokedAt)))
      .orderBy(desc(userAchievements.earnedAt), desc(userAchievements.key)),
    rarity(deps),
  ]);
  return shownAchievements(
    rows.map((r) => ({
      key: r.key,
      ...shownAt(r.key, r.earnedAt),
      ...(rare[r.key] === undefined ? {} : { rarity: rare[r.key] }),
    })),
  );
}

/** Рамка діє, лише поки ачівка, що її відкрила, здобута. */
const validFrame = (frame: string | null, earned: readonly AchievementDto[]): string | null =>
  frame && ACHIEVEMENT_FRAMES.includes(frame) && earned.some((e) => e.key === frame) ? frame : null;

/** Здобуте за ключем вітрини; нижчий ступінь групи — її найвищий здобутий. */
const pinned = (pin: string, earned: readonly AchievementDto[]) => {
  const group = achievementDef(pin)?.group;
  return earned.find((e) => e.key === pin || (group && achievementDef(e.key)?.group === group));
};

const validPins = (pins: readonly string[], earned: readonly AchievementDto[]) => [
  ...new Set(pins.flatMap((p) => pinned(p, earned) ?? [])),
];

/** Чи видно ачівки цьому глядачеві: усім, якщо не сховано; власнику й персоналу — завжди. */
async function access(
  db: Db,
  userId: number,
  visible: boolean,
  viewer: Viewer,
): Promise<'yes' | 'hidden' | 'no'> {
  if (visible) return 'yes';
  if (!viewer) return 'no';
  if (viewer.userId === userId) return 'hidden';
  const [v] = await db.select({ role: users.role }).from(users).where(eq(users.id, viewer.userId));
  return v && v.role !== 'user' ? 'hidden' : 'no';
}

/** Блок ачівок публічного профілю; `undefined` — сховано від цього глядача. */
export async function profileAchievements(
  deps: ReadDeps,
  userId: number,
  viewer: Viewer,
): Promise<ProfileAchievementsDto | undefined> {
  const s = await loadSettings(deps.db, userId);
  const seen = await access(deps.db, userId, s.visible, viewer);
  if (seen === 'no') return undefined;
  const earned = await loadEarned(deps, userId, viewer?.userId === userId);
  const chosen = validPins(s.pins, earned);
  const frame = validFrame(s.frame, earned);
  return {
    pinned: chosen.length ? chosen : earned.slice(0, ACHIEVEMENT_PINS_MAX),
    total: earned.length,
    ...(frame ? { frame } : {}),
    ...(seen === 'hidden' ? { hidden: true as const } : {}),
  };
}

/** `GET /api/users/:publicId/achievements`: сховано або людини немає — 404. */
export async function userAchievementsList(
  deps: ReadDeps,
  publicId: string,
  viewer: Viewer,
): Promise<UserAchievementsDto> {
  const [u] = await deps.db
    .select({ id: users.id, status: users.status })
    .from(users)
    .where(eq(users.publicId, publicId));
  if (!u || u.status !== 'active') throw new AppError(404, 'NOT_FOUND');
  const s = await loadSettings(deps.db, u.id);
  if ((await access(deps.db, u.id, s.visible, viewer)) === 'no') {
    throw new AppError(404, 'NOT_FOUND');
  }
  return { items: await loadEarned(deps, u.id, viewer?.userId === u.id) };
}

/** Прогрес рахується з усіх сесій людини, тож тримається в Redis кілька хвилин. */
async function progressOf(
  deps: ReadDeps,
  userId: number,
  now: Date,
): Promise<Record<string, number>> {
  const key = `achievements:progress:${userId}`;
  const cached = await deps.redis.get(key).catch(() => null);
  if (cached) return JSON.parse(cached) as Record<string, number>;
  const { facts, qualified } = await loadFacts(deps.db, [userId], now);
  const f = facts.get(userId);
  const have = f ? Object.fromEntries(evaluate(f, now, qualified).have) : {};
  await deps.redis.set(key, JSON.stringify(have), 'EX', PROGRESS_TTL_SEC).catch(() => null);
  return have;
}

/** `GET /api/me/achievements`: здобуті й прогрес решти (без прихованих). */
export async function myAchievements(
  deps: ReadDeps,
  userId: number,
  now = new Date(),
): Promise<MyAchievementsDto> {
  const [items, s, have, rows, taken] = await Promise.all([
    loadEarned(deps, userId, true),
    loadSettings(deps.db, userId),
    progressOf(deps, userId, now),
    deps.db
      .select({ key: userAchievements.key })
      .from(userAchievements)
      .where(eq(userAchievements.userId, userId)),
    limitedTaken(deps.db),
  ]);
  /** Обмежена: скільки місць лишилося; для решти — `undefined`. */
  const left = (a: (typeof ACHIEVEMENTS)[number]) =>
    a.limited ? Math.max(0, a.limited.places - (taken.get(a.key) ?? 0)) : undefined;
  // Відкликані не здобудуться знову — їх у прогресі немає.
  const done = new Set(rows.map((r) => r.key));
  const nextYear = ACHIEVEMENTS.find((a) => a.group === 'years' && !done.has(a.key))?.key;
  return {
    items,
    progress: ACHIEVEMENTS.filter(
      (a) => !done.has(a.key) && !a.hidden && (!a.group || a.key === nextYear) && left(a) !== 0,
    ).map((a) => {
      const l = left(a);
      return {
        key: a.key,
        have: Math.min(have[a.key] ?? 0, a.target),
        ...(l === undefined ? {} : { left: l }),
      };
    }),
    pins: validPins(s.pins, items).map((p) => p.key),
    frame: validFrame(s.frame, items),
    visible: s.visible,
  };
}

/** `PUT /api/me/achievements/settings`: у вітрину й рамку — лише здобуте. */
export async function updateAchievementSettings(
  deps: ReadDeps,
  userId: number,
  body: unknown,
): Promise<MyAchievementsDto> {
  const patch = achievementSettingsSchema.parse(body);
  const earned = await loadEarned(deps, userId, true);
  if (patch.pins?.some((p) => !pinned(p, earned))) throw new AppError(400, 'VALIDATION');
  if (patch.pins) patch.pins = validPins(patch.pins, earned).map((e) => e.key);
  if (patch.frame && !validFrame(patch.frame, earned)) throw new AppError(400, 'VALIDATION');
  const set = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
  if (Object.keys(set).length) {
    await deps.db.transaction(async (tx) => {
      await assertLiveUser(tx, userId);
      await tx
        .insert(achievementSettings)
        .values({ userId, ...set })
        .onDuplicateKeyUpdate({ set });
    });
  }
  return myAchievements(deps, userId);
}

// ---------- персонал ----------

/** Ачівки в картці людини (усі, з відкликаними). */
export async function adminAchievements(
  db: Db,
  viewer: { role: Role },
  publicId: string,
): Promise<AdminAchievementDto[]> {
  assertCan(viewer.role, 'complaints.review');
  const [u] = await db.select({ id: users.id }).from(users).where(eq(users.publicId, publicId));
  if (!u) throw new AppError(404, 'NOT_FOUND');
  const rows = await db
    .select()
    .from(userAchievements)
    .where(eq(userAchievements.userId, u.id))
    .orderBy(desc(userAchievements.earnedAt), desc(userAchievements.key));
  return rows.map((r) => ({
    key: r.key,
    earnedAt: r.earnedAt.toISOString(),
    revokedAt: r.revokedAt?.toISOString() ?? null,
  }));
}

/** Відкликати (за накрутку) чи повернути ачівку: ранг — як у санкцій; запис у журналі. */
export async function setAchievementRevoked(
  deps: ReadDeps,
  actorId: number,
  publicId: string,
  key: string,
  revoke: boolean,
  body?: unknown,
): Promise<AdminAchievementDto[]> {
  const reason = revoke ? achievementRevokeSchema.parse(body).reason : null;
  if (!achievementDef(key)) throw new AppError(404, 'NOT_FOUND');
  let role: Role = 'user';
  await deps.db.transaction(async (tx) => {
    role = await actorRole(tx, actorId);
    assertCan(role, 'sanctions.impose');
    const [u] = await tx
      .select({ id: users.id, role: users.role })
      .from(users)
      .where(eq(users.publicId, publicId));
    if (!u) throw new AppError(404, 'NOT_FOUND');
    assertCanActOn(role, u.role);
    const [row] = await tx
      .select({ revokedAt: userAchievements.revokedAt })
      .from(userAchievements)
      .where(and(eq(userAchievements.userId, u.id), eq(userAchievements.key, key)))
      .for('update');
    if (!row) throw new AppError(404, 'NOT_FOUND');
    if ((row.revokedAt !== null) === revoke) return;
    await tx
      .update(userAchievements)
      .set({ revokedAt: revoke ? new Date() : null })
      .where(and(eq(userAchievements.userId, u.id), eq(userAchievements.key, key)));
    await writeLog(tx, {
      actorId,
      action: revoke ? 'achievement.revoke' : 'achievement.restore',
      targetType: 'user',
      targetId: u.id,
      reason,
      meta: { achievement: key },
    });
  });
  await deps.redis.del(RARITY_KEY).catch(() => null);
  return adminAchievements(deps.db, { role }, publicId);
}
