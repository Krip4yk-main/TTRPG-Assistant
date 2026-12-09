import { and, eq, exists, inArray, isNotNull, or, sql } from 'drizzle-orm';
import {
  PROFILE_PRIVACY_KEYS,
  profileGamesQuerySchema,
  resolveTheme,
  type ProfileDto,
  type ProfileGamesPageDto,
  type ProfilePrivacy,
  type PublicProfileDto,
  type profileInputSchema,
} from '@nri/shared';
import type { z } from 'zod';
import { profileAchievements } from '../achievements/achievements.service.js';
import type { AppDeps } from '../app.js';
import type { Tx } from '../applications/applications.rules.js';
import type { Db } from '../db/client.js';
import type { Role } from '../auth/session.service.js';
import {
  gameMembers,
  gameSystems,
  games,
  gmBlacklist,
  hiddenProfileGames,
  userProfiles,
  users,
} from '../db/schema/index.js';
import { logEvent } from '../events/events.service.js';
import { profileTarget, publicBio, syncTextAlerts } from '../text-guard/alerts.js';
import { assertPublicText } from '../text-guard/texts.js';
import { assertLiveUser } from '../users/live-account.js';
import { AppError } from '../http/errors.js';
import { PROFILE_GAME_STATUSES, listProfileGames } from '../games/games.service.js';
import type { Viewer } from '../games/games.visibility.js';
import { haveCrossedPaths } from '../moderation/complaints.service.js';
import { NO_RATINGS } from '../ratings/ratings.aggregate.js';
import { userRatings } from '../ratings/ratings.service.js';

type ProfileRow = Omit<typeof userProfiles.$inferSelect, 'userId'>;
export type ProfilePatch = z.output<typeof profileInputSchema>;

const EMPTY: ProfileRow = {
  bio: null,
  city: null,
  favoriteSystemIds: [],
  preferredFormats: [],
  experience: null,
  welcomesNewcomers: false,
  privacy: {},
};

async function loadRow(db: Db | Tx, userId: number): Promise<ProfileRow> {
  const [row] = await db.select().from(userProfiles).where(eq(userProfiles.userId, userId));
  return row ?? EMPTY;
}

function resolvePrivacy(p: ProfileRow['privacy']): ProfilePrivacy {
  return Object.fromEntries(PROFILE_PRIVACY_KEYS.map((k) => [k, p[k] !== false])) as ProfilePrivacy;
}

function toDto(row: ProfileRow): ProfileDto {
  return {
    bio: row.bio,
    city: row.city,
    favoriteSystemIds: row.favoriteSystemIds,
    preferredFormats: row.preferredFormats,
    experience: row.experience,
    welcomesNewcomers: row.welcomesNewcomers,
    privacy: resolvePrivacy(row.privacy),
  };
}

export async function getOwnProfile(deps: AppDeps, userId: number): Promise<ProfileDto> {
  return toDto(await loadRow(deps.db, userId));
}

export async function updateProfile(
  deps: AppDeps,
  userId: number,
  patch: ProfilePatch,
): Promise<ProfileDto> {
  const { db } = deps;
  const { next, bioChanged } = await db.transaction(async (tx) => {
    // X-блокування рядка користувача (як у `assertLiveUser`, але виключне): злиття й перевірка
    // тексту — на свіжих даних, паралельні PATCH не складаються в неперевірений публічний опис.
    const [u] = await tx
      .select({ status: users.status })
      .from(users)
      .where(eq(users.id, userId))
      .for('update');
    if (u?.status !== 'active') throw new AppError(401, 'UNAUTHENTICATED');
    const current = await loadRow(tx, userId);
    // Як і в іграх: вимкнену систему можна лишити в улюблених, але не додати заново.
    const stored = new Set(current.favoriteSystemIds);
    const added = [...new Set(patch.favoriteSystemIds ?? [])].filter((id) => !stored.has(id));
    if (added.length) {
      const found = await tx
        .select({ id: gameSystems.id })
        .from(gameSystems)
        .where(and(inArray(gameSystems.id, added), eq(gameSystems.isActive, true)));
      if (found.length !== added.length) {
        throw new AppError(400, 'VALIDATION', { reason: 'UNKNOWN_SYSTEM' });
      }
    }
    const privacy: ProfileRow['privacy'] = { ...current.privacy };
    for (const k of PROFILE_PRIVACY_KEYS) {
      const v = patch.privacy?.[k];
      if (v !== undefined) privacy[k] = v;
    }
    const next: ProfileRow = {
      bio: patch.bio !== undefined ? patch.bio : current.bio,
      city: patch.city !== undefined ? patch.city : current.city,
      favoriteSystemIds: patch.favoriteSystemIds ?? current.favoriteSystemIds,
      preferredFormats: patch.preferredFormats ?? current.preferredFormats,
      experience: patch.experience !== undefined ? patch.experience : current.experience,
      welcomesNewcomers: patch.welcomesNewcomers ?? current.welcomesNewcomers,
      privacy,
    };
    // Текст, який бачать інші: схований опис перевіряється, коли його відкривають.
    const bio = publicBio(next);
    const bioBefore = publicBio(current);
    assertPublicText('bio', bio, bioBefore);
    await tx
      .insert(userProfiles)
      .values({ userId, ...next })
      .onDuplicateKeyUpdate({ set: next });
    return { next, bioChanged: bio !== bioBefore };
  });
  await logEvent(db, {
    type: 'profile.updated',
    userId,
    entityType: 'user',
    entityId: userId,
    payload: {
      fields: Object.keys(patch).filter((k) => patch[k as keyof ProfilePatch] !== undefined),
    },
  });
  if (bioChanged) await syncTextAlerts(deps, profileTarget(userId));
  return toDto(next);
}

export async function getPublicProfile(
  deps: AppDeps,
  publicId: string,
  viewer: Viewer,
): Promise<PublicProfileDto> {
  const [u] = await deps.db.select().from(users).where(eq(users.publicId, publicId));
  if (!u || u.status === 'pending') throw new AppError(404, 'NOT_FOUND');
  if (u.status === 'deleted') {
    return { publicId: u.publicId, status: 'deleted', ratings: { ...NO_RATINGS } };
  }
  const row = await loadRow(deps.db, u.id);
  const visible = resolvePrivacy(row.privacy);
  const dto: PublicProfileDto = {
    publicId: u.publicId,
    nickname: u.nickname,
    avatarUrl: u.avatarUrl,
    status: u.status,
    // Гостям і пошуковим системам позначку не показуємо.
    ...(u.isBanned && viewer ? { blocked: true as const } : {}),
    ...((await isBlockedBy(deps, viewer, u.id)) ? { blockedByMe: true as const } : {}),
    ...(viewer && viewer.userId !== u.id
      ? { canComplain: await haveCrossedPaths(deps.db, viewer.userId, u.id) }
      : {}),
    ...(u.uiTheme && u.uiShareDesign && !u.isBanned
      ? { design: resolveTheme(u.uiTheme, u.role) }
      : {}),
    ratings: await userRatings(deps, u.id),
  };
  if (visible.bio && row.bio !== null) dto.bio = row.bio;
  if (visible.city && row.city !== null) dto.city = row.city;
  if (visible.favoriteSystems) dto.favoriteSystemIds = row.favoriteSystemIds;
  if (visible.preferredFormats) dto.preferredFormats = row.preferredFormats;
  if (visible.experience && row.experience !== null) dto.experience = row.experience;
  if (row.welcomesNewcomers) dto.welcomesNewcomers = true;
  // Сховані ігри бачать лише власник профілю й персонал; решті вони не потрапляють навіть у вибірку.
  const showHidden = await canSeeHiddenGames(deps, u.id, viewer);
  const { asGm, asPlayer, gmMore, playerMore } = await listProfileGames(
    deps,
    u.id,
    viewer,
    showHidden,
  );
  const achievements = await profileAchievements(deps, u.id, viewer);
  if (achievements) dto.achievements = achievements;
  dto.gamesAsGm = asGm;
  dto.gamesAsPlayer = asPlayer;
  if (gmMore) dto.gamesAsGmMore = true;
  if (playerMore) dto.gamesAsPlayerMore = true;
  if (showHidden) {
    const rows = await deps.db
      .select({ gameId: hiddenProfileGames.gameId })
      .from(hiddenProfileGames)
      .where(eq(hiddenProfileGames.userId, u.id));
    dto.hiddenGameIds = rows.map((r) => r.gameId);
  }
  return dto;
}

/** Чи заблокував глядач цю людину (зворотний бік блокування назовні не видно). */
async function isBlockedBy(deps: AppDeps, viewer: Viewer, userId: number): Promise<boolean> {
  if (!viewer || viewer.userId === userId) return false;
  const [b] = await deps.db
    .select({ id: gmBlacklist.userId })
    .from(gmBlacklist)
    .where(and(eq(gmBlacklist.gmUserId, viewer.userId), eq(gmBlacklist.userId, userId)));
  return Boolean(b);
}

const STAFF_ROLES: Role[] = ['moderator', 'admin', 'owner'];

/** Власник профілю й персонал бачать сховані ігри (роль — свіжа з БД, не з кешу сесії). */
async function canSeeHiddenGames(
  deps: AppDeps,
  profileUserId: number,
  viewer: Viewer,
): Promise<boolean> {
  if (!viewer) return false;
  if (viewer.userId === profileUserId) return true;
  const [v] = await deps.db
    .select({ role: users.role })
    .from(users)
    .where(eq(users.id, viewer.userId));
  return !!v && STAFF_ROLES.includes(v.role);
}

/**
 * Сховати/показати гру в історії власного профілю. Гра має бути в історії (опублікована, майстер
 * чи будь-яке членство — як у `listProfileGames`), інакше 404. Ідемпотентно.
 */
export async function setProfileGameHidden(
  deps: AppDeps,
  userId: number,
  gameId: number,
  hidden: boolean,
): Promise<void> {
  const { db } = deps;
  const [g] = await db
    .select({ id: games.id })
    .from(games)
    .where(
      and(
        eq(games.id, gameId),
        inArray(games.status, PROFILE_GAME_STATUSES),
        isNotNull(games.publishedAt),
        or(
          eq(games.gmUserId, userId),
          exists(
            db
              .select({ one: sql`1` })
              .from(gameMembers)
              .where(and(eq(gameMembers.gameId, games.id), eq(gameMembers.userId, userId))),
          ),
        ),
      ),
    );
  if (!g) throw new AppError(404, 'NOT_FOUND');
  if (hidden) {
    await db.transaction(async (tx) => {
      await assertLiveUser(tx, userId);
      await tx
        .insert(hiddenProfileGames)
        .values({ userId, gameId })
        .onDuplicateKeyUpdate({ set: { userId } });
    });
  } else {
    await db
      .delete(hiddenProfileGames)
      .where(and(eq(hiddenProfileGames.userId, userId), eq(hiddenProfileGames.gameId, gameId)));
  }
}

export type PublicProfileHead = {
  status: 'active' | 'deleted';
  isBanned: boolean;
  nickname: string | null;
  avatarUrl: string | null;
  bio: string | null;
};

/** Легка «голова» профілю для OG: без списків ігор; `null` — немає або ще pending. */
export async function getPublicProfileHead(
  deps: AppDeps,
  publicId: string,
): Promise<PublicProfileHead | null> {
  const [u] = await deps.db.select().from(users).where(eq(users.publicId, publicId));
  if (!u || u.status === 'pending') return null;
  if (u.status === 'deleted') {
    return { status: 'deleted', isBanned: false, nickname: null, avatarUrl: null, bio: null };
  }
  const row = await loadRow(deps.db, u.id);
  const visible = resolvePrivacy(row.privacy);
  return {
    status: 'active',
    isBanned: u.isBanned,
    nickname: u.nickname,
    avatarUrl: u.avatarUrl,
    bio: visible.bio ? row.bio : null,
  };
}

/**
 * Наступна сторінка ігор профілю (План 77): ті самі правила видимості, що й у профілі; видалений
 * чи невідомий — 404, приватність історії ігор не змінює (списки бачать усі).
 */
export async function getProfileGamesPage(
  deps: AppDeps,
  publicId: string,
  viewer: Viewer,
  query: unknown,
): Promise<ProfileGamesPageDto> {
  const { role, offset } = profileGamesQuerySchema.parse(query);
  const [u] = await deps.db.select().from(users).where(eq(users.publicId, publicId));
  if (!u || u.status === 'pending' || u.status === 'deleted') throw new AppError(404, 'NOT_FOUND');
  const showHidden = await canSeeHiddenGames(deps, u.id, viewer);
  const page = await listProfileGames(deps, u.id, viewer, showHidden, { offset, role });
  return role === 'gm'
    ? { items: page.asGm, more: page.gmMore }
    : { items: page.asPlayer, more: page.playerMore };
}
