import { isDeepStrictEqual } from 'node:util';
import { loadVisibleClubs } from '../partners/clubs.service.js';
import { visibleGameVenue } from '../partners/venues.service.js';
import {
  and,
  asc,
  count,
  desc,
  eq,
  exists,
  inArray,
  isNotNull,
  isNull,
  lt,
  notExists,
  notInArray,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import { ZodError } from 'zod';
import {
  CAMPAIGN_PAUSED_REASON,
  type EventType,
  expandOccurrences,
  GAME_LOCKED_AFTER_PUBLISH,
  type GameAction,
  type GameCardDto,
  type GameDto,
  type GameInput,
  gameInputSchema,
  gameKindChangeSchema,
  type GameKind,
  gamePatchSchema,
  type GameStatus,
  type GameTransitionDto,
  type GameViewDto,
  type GameViewerDto,
  isRestrictedGame,
  isSeriesKind,
  meetsAgeRating,
  FINISHED_GAME_STATUSES,
  type FinishedGameStatus,
  MY_GAMES_PAGE,
  type MyGameCardDto,
  type MyGamesOverviewDto,
  type MyGamesPageDto,
  myGamesHistoryQuerySchema,
  pauseInputSchema,
  PROFILE_GAMES_PAGE,
  type ProfileGameRole,
  type RestrictedGameDto,
  resumeInputSchema,
  scheduleRuleInputSchema,
  SERIES_KINDS,
  THEME_IDS,
  toZoned,
} from '@nri/shared';
import type { AppDeps } from '../app.js';
import { getCalendarSettings } from '../availability/availability.service.js';
import type { Db } from '../db/client.js';
import type { SessionUser } from '../auth/session.service.js';
import {
  contentWarnings,
  gameApplications,
  gameBans,
  gameContentWarnings,
  gameMembers,
  gameSafetyTopics,
  games,
  gmBlacklist,
  hiddenProfileGames,
  gameSessions,
  gameSystems,
  genres,
  publishedRatings,
  userProfiles,
  users,
} from '../db/schema/index.js';
import { publishedOverall, round1 } from '../ratings/ratings.aggregate.js';
import { truncateDescription } from '../seo/excerpt.js';
import {
  applyAgeRatingRaise,
  cancelPendingForGames,
  isRatingRaised,
  logCancelled,
  type CancelledApplication,
  type Tx,
} from '../applications/applications.rules.js';
import { logEvent } from '../events/events.service.js';
import { assertNearestSessionPinned } from '../sessions/start-window.js';
import {
  cancelFutureSessions,
  cancelledGameTime,
  logSessionsCancelled,
  materializeForRow,
  replaceRuleSessions,
  restartRuleAfterPause,
  RULE_CHANGED_REASON,
} from '../sessions/materialize.js';
import { assertNoSanction, isPaid } from '../moderation/sanctions.enforce.js';
import { enqueuePlayAgain } from '../chronicle/play-again.service.js';
import { AppError } from '../http/errors.js';
import { evictSitemap } from '../seo/sitemap-cache.js';
import { assertImageUrl } from '../http/image-url.js';
import { assertNotTakenDown } from '../moderation/game-content.js';
import { toCardView, toGameView, viewerAge, type Viewer } from './games.visibility.js';
import { deadGameIdsOf, sessionAnchors, stalenessOf, keepUpdatedAt } from './dead-games/rules.js';
import {
  applicationsChanged,
  closeMembersRoom,
  emitGameChanged,
  sessionsChanged,
} from '../realtime/game-rooms.js';
import {
  markGameSessionsViewed,
  markOwnChange,
  markViewed,
  seenFor,
} from '../views/views.service.js';
import { recordTermChanges } from './term-changes.js';
import { channelPostDto, syncChannelPost } from '../telegram-channel/channel.service.js';
import { syncTextAlerts, wholeGameTarget } from '../text-guard/alerts.js';
import { assertGameTexts, changedGameFields } from '../text-guard/texts.js';
import { logger } from '../lib/logger.js';

type GameRow = typeof games.$inferSelect;

export interface Loaded {
  row: GameRow;
  gm: GameDto['gm'];
  systemName: string | null;
  memberCount: number;
  /** Матеріалізовані сесії; `null` — у гри їх немає (тоді найближча — з правила). */
  sessions: SessionStats | null;
  /**
   * Опублікований загальний рейтинг майстра як у БД (2 знаки; ключ сортування `gm_rating`);
   * `null` — немає зрізу.
   */
  gmOverall: number | null;
  /** Рейтинг — від постійних гравців. */
  gmRegulars: boolean;
  /** Ключ `sortAt`, якщо його просили. */
  sortAt?: Date | null;
  /** Основний клуб гри, якщо позначка видима (План 84). */
  club?: { id: number; name: string };
  /** Усі видимі клуби гри (План 84). */
  clubs?: { main: { id: number; name: string } | null; partners: { id: number; name: string }[] };
}

/** Зведення матеріалізованих сесій гри для `nextSessionAt`. */
export interface SessionStats {
  /** Найближча `scheduled` сесія, що починається не раніше моменту завантаження. */
  nextScheduled: Date | null;
  /** Вікно початку цієї сесії, хв; `null` — точний час (або сесії немає). */
  nextScheduledWindow: number | null;
  /** Найпізніший матеріалізований слот правила: слоти після нього ще не створено. */
  lastRuleSlot: Date | null;
}

const DAY_MS = 86_400_000;
/** Горизонт пошуку найближчої сесії (з запасом на щомісячні ігри). */
const NEXT_SESSION_HORIZON_MS = 70 * DAY_MS;

// ---------- завантаження й перетворення ----------

/** Агрегат дати повертається рядком 'YYYY-MM-DD HH:MM:SS' (UTC, див. db/client.ts). */
const asDate = (v: string | Date | null): Date | null =>
  v === null ? null : v instanceof Date ? v : new Date(`${v.replace(' ', 'T')}Z`);

/**
 * Ігри з майстром, назвою системи й кількістю учасників (одним пакетним запитом). `sortAt` —
 * обчислюваний ключ порядку, який треба повернути разом із грою.
 */
export async function loadGames(
  deps: Pick<AppDeps, 'db'>,
  where: SQL | undefined,
  order: SQL[] = [desc(games.createdAt), desc(games.id)],
  limit?: number,
  sortAt?: SQL<string | Date | null>,
  offset = 0,
): Promise<Loaded[]> {
  const { db } = deps;
  const query = db
    .select({
      row: games,
      gmPublicId: users.publicId,
      gmNickname: users.nickname,
      gmAvatarUrl: users.avatarUrl,
      gmIsBanned: users.isBanned,
      systemName: gameSystems.name,
      gmOverall: publishedRatings.overall,
      gmUnits: publishedRatings.units,
      gmRegulars: publishedRatings.regulars,
      sortAt: sortAt ?? sql<null>`null`,
    })
    .from(games)
    .innerJoin(users, eq(users.id, games.gmUserId))
    .leftJoin(gameSystems, eq(gameSystems.id, games.systemId))
    .leftJoin(
      publishedRatings,
      and(eq(publishedRatings.userId, games.gmUserId), eq(publishedRatings.role, 'gm')),
    )
    .where(where)
    .orderBy(...order);
  const rows = await (limit === undefined ? query : query.limit(limit).offset(offset));
  if (rows.length === 0) return [];
  const counts = await db
    .select({ gameId: gameMembers.gameId, n: count() })
    .from(gameMembers)
    .where(
      and(
        inArray(
          gameMembers.gameId,
          rows.map((r) => r.row.id),
        ),
        isNull(gameMembers.leftAt),
      ),
    )
    .groupBy(gameMembers.gameId);
  const byGame = new Map(counts.map((c) => [c.gameId, c.n]));
  const stats = await sessionStats(
    deps,
    rows.map((r) => r.row.id),
    new Date(),
  );
  const clubs = await loadVisibleClubs(
    db,
    rows.map((r) => r.row.id),
  );
  return rows.map((r) => ({
    row: r.row,
    gm: {
      publicId: r.gmPublicId,
      nickname: r.gmNickname,
      avatarUrl: r.gmAvatarUrl,
      ...(r.gmIsBanned ? { blocked: true as const } : {}),
    },
    systemName: r.systemName,
    memberCount: byGame.get(r.row.id) ?? 0,
    sessions: stats.get(r.row.id) ?? null,
    gmOverall: publishedOverall(r.gmOverall, r.gmUnits),
    gmRegulars: r.gmRegulars === true,
    ...(sortAt ? { sortAt: asDate(r.sortAt) } : {}),
    ...(clubs.get(r.row.id)?.main ? { club: clubs.get(r.row.id)!.main! } : {}),
    ...(clubs.get(r.row.id) ? { clubs: clubs.get(r.row.id)! } : {}),
  }));
}

/** Зведення сесій для набору ігор — одним запитом (без N+1). */
async function sessionStats(
  deps: Pick<AppDeps, 'db'>,
  gameIds: number[],
  now: Date,
): Promise<Map<number, SessionStats>> {
  const rows = await deps.db
    .select({
      gameId: gameSessions.gameId,
      nextScheduled: sql<
        string | null
      >`min(case when ${gameSessions.status} = 'scheduled' and ${gameSessions.startsAt} >= ${now} then ${gameSessions.startsAt} end)`,
      lastRuleSlot: sql<string | null>`max(${gameSessions.ruleStartsAt})`,
      // Вікно саме тієї сесії, що дала `nextScheduled` (той самий фільтр, найраніша).
      nextScheduledWindow: sql<
        number | null
      >`(select s2.start_window_minutes from game_sessions s2 where s2.game_id = ${gameSessions.gameId} and s2.status = 'scheduled' and s2.starts_at >= ${now} order by s2.starts_at, s2.id limit 1)`,
    })
    .from(gameSessions)
    .where(inArray(gameSessions.gameId, gameIds))
    .groupBy(gameSessions.gameId);
  return new Map(
    rows.map((r) => [
      r.gameId,
      {
        nextScheduled: asDate(r.nextScheduled),
        nextScheduledWindow: r.nextScheduledWindow === null ? null : Number(r.nextScheduledWindow),
        lastRuleSlot: asDate(r.lastRuleSlot),
      },
    ]),
  );
}

async function loadOne(deps: AppDeps, id: number): Promise<Loaded | null> {
  const [g] = await loadGames(deps, eq(games.id, id));
  return g ?? null;
}

/** Теми каталогу попереджень, прив'язані до гри: попередження, межі й завіси. */
interface CatalogRefs {
  contentWarningIds: number[];
  lineWarningIds: number[];
  veilWarningIds: number[];
}

export async function catalogRefsOf(db: Db | Tx, gameId: number): Promise<CatalogRefs> {
  // Послідовно: у транзакції обидва запити йдуть одним з'єднанням.
  const warnings = await db
    .select({ id: gameContentWarnings.warningId })
    .from(gameContentWarnings)
    .where(eq(gameContentWarnings.gameId, gameId))
    .orderBy(asc(gameContentWarnings.warningId));
  const topics = await db
    .select({ id: gameSafetyTopics.warningId, kind: gameSafetyTopics.kind })
    .from(gameSafetyTopics)
    .where(eq(gameSafetyTopics.gameId, gameId))
    .orderBy(asc(gameSafetyTopics.warningId));
  return {
    contentWarningIds: warnings.map((r) => r.id),
    lineWarningIds: topics.filter((t) => t.kind === 'line').map((t) => t.id),
    veilWarningIds: topics.filter((t) => t.kind === 'veil').map((t) => t.id),
  };
}

/**
 * Записує теми каталогу гри. `replace` — спершу видаляє наявні (лише ті набори, що змінено
 * патчем: `warnings` — попередження, `safety` — межі й завіси).
 */
async function writeCatalogRefs(
  tx: Tx,
  gameId: number,
  g: GameInput,
  replace?: { warnings: boolean; safety: boolean },
): Promise<void> {
  const warnings = !replace || replace.warnings;
  const safety = !replace || replace.safety;
  if (warnings) {
    if (replace) await tx.delete(gameContentWarnings).where(eq(gameContentWarnings.gameId, gameId));
    if (g.contentWarningIds.length) {
      await tx
        .insert(gameContentWarnings)
        .values(g.contentWarningIds.map((warningId) => ({ gameId, warningId })));
    }
  }
  if (safety) {
    if (replace) await tx.delete(gameSafetyTopics).where(eq(gameSafetyTopics.gameId, gameId));
    const topics = [
      ...g.lines.warningIds.map((warningId) => ({ gameId, warningId, kind: 'line' as const })),
      ...g.veils.warningIds.map((warningId) => ({ gameId, warningId, kind: 'veil' as const })),
    ];
    if (topics.length) await tx.insert(gameSafetyTopics).values(topics);
  }
}

/**
 * Найближча сесія, що починається не раніше `now`; для завершених/скасованих/на паузі — `null`.
 * Матеріалізовані сесії мають пріоритет (перенесення й скасування враховано): найближча
 * `scheduled` або перший слот правила після вже матеріалізованих, якщо він раніший. Гра
 * без матеріалізованих сесій (чернетка) — з правила.
 */
function nextSession(
  l: Pick<Loaded, 'row' | 'sessions'>,
  now: Date,
): { at: string; windowMinutes: number | null } | null {
  const { row, sessions } = l;
  if (row.status === 'finished' || row.status === 'cancelled' || row.status === 'paused') {
    return null;
  }
  const scheduled =
    sessions?.nextScheduled && sessions.nextScheduled >= now ? sessions.nextScheduled : null;
  const fromRule = ruleNext(row, sessions?.lastRuleSlot ?? null, now);
  // Матеріалізована сесія — зі своїм вікном (перенесена/уточнена могла змінити його);
  // ще не матеріалізований слот правила — з вікном правила.
  if (scheduled && (!fromRule || scheduled <= fromRule)) {
    return { at: scheduled.toISOString(), windowMinutes: sessions?.nextScheduledWindow ?? null };
  }
  return fromRule ? { at: fromRule.toISOString(), windowMinutes: row.startWindowMinutes } : null;
}

/** `nextSessionAt` і `nextSessionWindowMinutes` для DTO. */
function nextSessionFields(
  l: Pick<Loaded, 'row' | 'sessions'>,
  now: Date,
): { nextSessionAt: string | null; nextSessionWindowMinutes: number | null } {
  const next = nextSession(l, now);
  return { nextSessionAt: next?.at ?? null, nextSessionWindowMinutes: next?.windowMinutes ?? null };
}

/** Перший слот правила ≥ `now` і пізніший за `after` (останній матеріалізований); без дати — `null`. */
function ruleNext(row: GameRow, after: Date | null, now: Date): Date | null {
  if (row.startsAt === null) return null;
  const fromMs = after ? Math.max(now.getTime(), after.getTime() + 1) : now.getTime();
  const from = new Date(fromMs);
  const to = new Date(Math.max(fromMs, row.startsAt.getTime()) + NEXT_SESSION_HORIZON_MS);
  const [first] = expandOccurrences(
    {
      startsAt: row.startsAt.toISOString(),
      durationMinutes: row.durationMinutes,
      recurrence: row.recurrence,
      weekdays: row.weekdays,
      timezone: row.timezone,
    },
    from,
    to,
  );
  return first ? first.start : null;
}

function omit<T extends object, K extends keyof T>(o: T, ...keys: K[]): Omit<T, K> {
  const copy = { ...o };
  for (const k of keys) delete copy[k];
  return copy;
}

const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);

export function toInput(row: GameRow, refs: CatalogRefs): GameInput {
  return {
    title: row.title,
    description: row.description,
    systemId: row.systemId,
    systemOther: row.systemOther,
    genreId: row.genreId,
    format: row.format,
    city: row.city,
    address: row.address,
    platform: row.platform,
    kind: row.kind,
    startsAt: iso(row.startsAt),
    durationMinutes: row.durationMinutes,
    startWindowMinutes: row.startWindowMinutes,
    recurrence: row.recurrence,
    weekdays: row.weekdays,
    minPlayers: row.minPlayers,
    maxPlayers: row.maxPlayers,
    priceUah: row.priceUah,
    ageRating: row.ageRating,
    experience: row.experience,
    language: row.language,
    sessionsEstimate: row.sessionsEstimate,
    playStyles: row.playStyles,
    requirements: row.requirements,
    coverUrl: row.coverUrl,
    channelLinks: row.channelLinks,
    applicationQuestions: row.applicationQuestions,
    customWarnings: row.customWarnings,
    contentWarningIds: refs.contentWarningIds,
    showWhenFull: row.showWhenFull,
    safetyTools: row.safetyTools,
    lines: { warningIds: refs.lineWarningIds, custom: row.linesCustom },
    veils: { warningIds: refs.veilWarningIds, custom: row.veilsCustom },
    showInChannel: row.showInChannel,
    unlisted: row.unlisted,
    uiTheme: THEME_IDS.find((t) => t === row.uiTheme) ?? null,
    autoProgress: row.autoProgressSince !== null,
    showOnPartners: row.showOnPartners,
  };
}

/** Рейтинг майстра для показу; позначка — лише разом із рейтингом. */
const gmRatingOf = (l: Loaded): { gmRating: number | null; gmRegulars?: true } =>
  l.gmOverall === null
    ? { gmRating: null }
    : { gmRating: round1(l.gmOverall), ...(l.gmRegulars ? { gmRegulars: true as const } : {}) };

function systemRef(l: Loaded): GameDto['system'] {
  return l.row.systemId !== null && l.systemName !== null
    ? { id: l.row.systemId, name: l.systemName }
    : null;
}

const freeSlots = (l: Loaded) => Math.max(0, l.row.maxPlayers - l.memberCount);

export function toGameDto(l: Loaded, refs: CatalogRefs, now: Date): GameDto {
  return {
    id: l.row.id,
    ...omit(toInput(l.row, refs), 'systemId'),
    system: systemRef(l),
    gm: l.gm,
    timezone: l.row.timezone,
    status: l.row.status,
    ...nextSessionFields(l, now),
    freeSlots: freeSlots(l),
    publishedAt: iso(l.row.publishedAt),
    startedAt: iso(l.row.startedAt),
    finishedAt: iso(l.row.finishedAt),
    cancelledAt: iso(l.row.cancelledAt),
    pausedAt: iso(l.row.pausedAt),
    pauseReason: l.row.pauseReason,
    pauseNote: l.row.pauseNote,
    createdAt: l.row.createdAt.toISOString(),
    updatedAt: l.row.updatedAt.toISOString(),
    ...gmRatingOf(l),
    closedByAdmin: l.row.closedByAdmin,
  };
}

export function toCardDto(l: Loaded, now: Date = new Date()): GameCardDto {
  const r = l.row;
  return {
    id: r.id,
    title: r.title,
    // Короткий опис — той самий, що в meta description сторінки гри (≤ 200 символів з «…»).
    summary: truncateDescription(r.description) || null,
    coverUrl: r.coverUrl,
    system: systemRef(l),
    systemOther: r.systemOther,
    genreId: r.genreId,
    gm: l.gm,
    format: r.format,
    city: r.city,
    ...nextSessionFields(l, now),
    timezone: r.timezone,
    freeSlots: freeSlots(l),
    maxPlayers: r.maxPlayers,
    priceUah: r.priceUah,
    ageRating: r.ageRating,
    kind: r.kind,
    language: r.language,
    sessionsEstimate: r.sessionsEstimate,
    playStyles: r.playStyles,
    status: r.status,
    ...gmRatingOf(l),
    ...(l.club ? { club: l.club } : {}),
  };
}

async function gmView(deps: AppDeps, id: number): Promise<GameDto> {
  const l = await loadOne(deps, id);
  if (!l) throw new AppError(404, 'NOT_FOUND');
  return {
    ...toGameDto(l, await catalogRefsOf(deps.db, id), new Date()),
    channelPost: await channelPostDto(deps, id),
  };
}

// ---------- перевірки ----------

/** Глядач за id користувача; пояс і дата народження — свіжі з БД. */
export async function viewerById(deps: Pick<AppDeps, 'db'>, userId: number): Promise<Viewer> {
  const [u] = await deps.db
    .select({ birthDate: users.birthDate, timezone: users.timezone })
    .from(users)
    .where(eq(users.id, userId));
  return u ? { userId, birthDate: u.birthDate, timezone: u.timezone } : null;
}

/** Глядач для правил видимості (`null` — гість). */
export async function resolveViewer(deps: AppDeps, user: SessionUser | undefined): Promise<Viewer> {
  return user ? viewerById(deps, user.userId) : null;
}

async function loadGm(deps: AppDeps, userId: number): Promise<NonNullable<Viewer>> {
  const viewer = await viewerById(deps, userId);
  if (!viewer) throw new AppError(401, 'UNAUTHENTICATED');
  return viewer;
}

function assertGmAge(gm: Viewer, g: GameInput, now: Date): void {
  if (!meetsAgeRating(viewerAge(gm, now), g.ageRating)) {
    throw new AppError(403, 'AGE_RESTRICTED_CREATE');
  }
}

/** Згоду на показ у Telegram-каналі можна дати, лише якщо канал налаштовано. */
function assertChannelEnabled(deps: AppDeps, after: GameInput, before?: GameInput): void {
  if (!after.showInChannel || before?.showInChannel) return;
  if (!deps.env.TELEGRAM_GAMES_CHANNEL_ID) throw new AppError(409, 'CHANNEL_DISABLED');
}

async function assertCatalogRefs(deps: AppDeps, g: GameInput, prev?: GameInput): Promise<void> {
  const { db } = deps;
  const fail = (reason: string) => {
    throw new AppError(400, 'VALIDATION', { reason });
  };
  // Неактивну систему можна лишити в уже створеній грі, але не обрати заново.
  if (g.systemId !== null && g.systemId !== prev?.systemId) {
    const [s] = await db
      .select({ id: gameSystems.id })
      .from(gameSystems)
      .where(and(eq(gameSystems.id, g.systemId), eq(gameSystems.isActive, true)));
    if (!s) fail('UNKNOWN_SYSTEM');
  }
  const [genre] = await db.select({ id: genres.id }).from(genres).where(eq(genres.id, g.genreId));
  if (!genre) fail('UNKNOWN_GENRE');
  // Теми каталогу попереджень (самі попередження, межі й завіси) мають існувати.
  const warningIds = [
    ...new Set([...g.contentWarningIds, ...g.lines.warningIds, ...g.veils.warningIds]),
  ];
  if (warningIds.length) {
    const found = await db
      .select({ id: contentWarnings.id })
      .from(contentWarnings)
      .where(inArray(contentWarnings.id, warningIds));
    if (found.length !== warningIds.length) fail('UNKNOWN_WARNING');
  }
}

/** Гра, якою керує користувач: чужа чернетка → 404, інша чужа гра → 403. */
export async function loadOwned(deps: AppDeps, userId: number, id: number): Promise<Loaded> {
  const l = await loadOne(deps, id);
  if (!l) throw new AppError(404, 'NOT_FOUND');
  if (l.row.gmUserId !== userId) {
    throw l.row.status === 'draft'
      ? new AppError(404, 'NOT_FOUND')
      : new AppError(403, 'FORBIDDEN');
  }
  return l;
}

function columns(g: GameInput) {
  return {
    ...omit(g, 'contentWarningIds', 'lines', 'veils', 'autoProgress'),
    linesCustom: g.lines.custom,
    veilsCustom: g.veils.custom,
    startsAt: g.startsAt === null ? null : new Date(g.startsAt),
  };
}

// ---------- операції ----------

export async function createGame(deps: AppDeps, userId: number, body: unknown): Promise<GameDto> {
  const { db } = deps;
  const gm = await loadGm(deps, userId);
  // «Мертві» ігри майстра блокують створення нових, доки він їх не закриє чи не скаже «все ок».
  const deadGameIds = await deadGameIdsOf(db, userId);
  if (deadGameIds.length) throw new AppError(409, 'GAME_CREATION_BLOCKED', { deadGameIds });
  const input = gameInputSchema(gm.timezone).parse(body);
  const now = new Date();
  assertGmAge(gm, input, now);
  assertChannelEnabled(deps, input);
  await assertCatalogRefs(deps, input);
  // `no_paid_create`: нову платну гру не створити (безплатну — можна).
  if (isPaid(input.priceUah)) await assertNoSanction(db, userId, 'no_paid_create', now);
  // Мережевий запит — до транзакції (не тримаємо її відкритою під час завантаження).
  if (input.coverUrl !== null) await assertImageUrl(deps, 'coverUrl', input.coverUrl);
  const autoProgress =
    input.autoProgress ?? (await getCalendarSettings(deps, userId)).gameAutoProgress;
  const id = await db.transaction(async (tx) => {
    const [res] = await tx
      .insert(games)
      .values({
        ...columns(input),
        gmUserId: userId,
        timezone: gm.timezone,
        status: 'draft',
        autoProgressSince: autoProgress ? now : null,
      })
      .$returningId();
    const gameId = res!.id;
    await writeCatalogRefs(tx, gameId, input);
    return gameId;
  });
  await logEvent(db, { type: 'game.created', userId, entityType: 'game', entityId: id });
  await markOwnChange(deps, userId, 'game', [id]);
  return gmView(deps, id);
}

const COPY_SUFFIX = ' (копія)';

/** «<назва> (копія)» не довше 120 символів; ріжемо по кодових точках (без обірваних сурогатів). */
export function copyTitle(title: string): string {
  const chars = Array.from(title);
  while (chars.length && (chars.join('') + COPY_SUFFIX).length > 120) chars.pop();
  return `${chars.join('').trimEnd()}${COPY_SUFFIX}`;
}

/**
 * Копія гри майстра: чернетка з описом і правилом розкладу, але без дати старту (`startsAt =
 * null` — майстер задає її у формі перед публікацією), без учасників, сесій і паузи.
 */
export async function cloneGame(deps: AppDeps, userId: number, id: number): Promise<GameDto> {
  const { db } = deps;
  const { row: source } = await loadOwned(deps, userId, id);
  // Закриту адміністрацією гру копією не воскресити; завершену чи скасовану — можна (джерело не змінюється).
  if (source.closedByAdmin) throw new AppError(403, 'FORBIDDEN');
  const gm = await loadGm(deps, userId);
  const deadGameIds = await deadGameIdsOf(db, userId);
  if (deadGameIds.length) throw new AppError(409, 'GAME_CREATION_BLOCKED', { deadGameIds });
  const now = new Date();
  const prev = toInput(source, await catalogRefsOf(db, id));
  // Пояс копії — пояс джерела: дні тижня правила перевірені саме в ньому.
  const tz = source.timezone;
  const input = gameInputSchema(tz).parse({
    ...prev,
    title: copyTitle(source.title),
    startsAt: null,
    showInChannel: false,
    showOnPartners: false,
  });
  assertGmAge(gm, input, now);
  await assertCatalogRefs(deps, input, prev);
  if (isPaid(input.priceUah)) await assertNoSanction(db, userId, 'no_paid_create', now);
  // Обкладинку вже перевірено при збереженні оригіналу: те саме посилання без нового запиту.
  const copyId = await db.transaction(async (tx) => {
    const [res] = await tx
      .insert(games)
      .values({
        ...columns(input),
        gmUserId: userId,
        timezone: tz,
        status: 'draft',
        autoProgressSince: input.autoProgress ? now : null,
        // Копія неопублікованої копії — від того самого джерела.
        clonedFrom: source.publishedAt === null ? (source.clonedFrom ?? id) : id,
      })
      .$returningId();
    const gameId = res!.id;
    await writeCatalogRefs(tx, gameId, input);
    return gameId;
  });
  await logEvent(db, {
    type: 'game.created',
    userId,
    entityType: 'game',
    entityId: copyId,
    payload: { clonedFrom: id },
  });
  await markOwnChange(deps, userId, 'game', [copyId]);
  return gmView(deps, copyId);
}

/** Точка для тестів гонки: викликається між читанням гри й записом `PATCH`. */
export const patchHooks: { beforeWrite?: (gameId: number) => Promise<void> } = {};
/** Точка для тестів гонки: між першим читанням гри й транзакцією нового правила розкладу. */
export const ruleHooks: { beforeWrite?: (gameId: number) => Promise<void> } = {};

export async function updateGame(
  deps: AppDeps,
  userId: number,
  id: number,
  body: unknown,
): Promise<GameDto> {
  const { db } = deps;
  const patch = gamePatchSchema.parse(body);
  const { row: seen } = await loadOwned(deps, userId, id);
  if (seen.status === 'finished' || seen.status === 'cancelled') {
    // Закриту гру не змінити, але прибрати її допис із каналу можна завжди.
    if (patch.showInChannel !== false || Object.keys(patch).length !== 1) {
      throw new AppError(409, 'GAME_INVALID_TRANSITION');
    }
    return seen.showInChannel ? withdrawFromChannel(deps, userId, id) : gmView(deps, id);
  }
  // Нове посилання на обкладинку перевіряється до транзакції; незмінене — ні (уже перевірене).
  if (patch.coverUrl != null && patch.coverUrl !== seen.coverUrl) {
    await assertImageUrl(deps, 'coverUrl', patch.coverUrl);
  }
  await patchHooks.beforeWrite?.(id);
  const gm = await loadGm(deps, userId);
  const now = new Date();
  const result = await db.transaction(async (tx) => {
    // Патч зливається зі свіжим рядком під X-блокуванням: паралельний PATCH чи нове правило
    // (`PUT /schedule`) не загубляться. Якщо статус змінився після першого читання
    // (опублікували/скасували) — 409, заблоковані поля не змінюються.
    const [row] = await tx.select().from(games).where(eq(games.id, id)).for('update');
    if (!row || row.status !== seen.status) throw new AppError(409, 'GAME_INVALID_TRANSITION');
    const current = toInput(row, await catalogRefsOf(tx, id));
    if (row.status !== 'draft') {
      for (const field of GAME_LOCKED_AFTER_PUBLISH) {
        if (patch[field] !== undefined && patch[field] !== current[field]) {
          throw new AppError(409, 'GAME_FIELD_LOCKED', { field });
        }
      }
    }
    const next = gameInputSchema(row.timezone).parse({ ...current, ...patch });
    // Порожня дата старту — лише в чернетці.
    if (next.startsAt === null && row.status !== 'draft') {
      throw new AppError(422, 'GAME_START_REQUIRED');
    }
    assertGmAge(gm, next, now);
    assertChannelEnabled(deps, next, current);
    // `no_paid_create`: безплатну гру не зробити платною (наявна платна лишається як є).
    if (isPaid(next.priceUah) && !isPaid(row.priceUah)) {
      await assertNoSanction(tx, userId, 'no_paid_create', now);
    }
    await assertCatalogRefs(deps, next, current);
    // Зміна розкладу опублікованої гри — те саме, що нове правило (`PUT /schedule`): перша
    // сесія має бути в майбутньому, майбутні сесії правила замінюються.
    const ruleChanged = row.status !== 'draft' && isRuleChanged(current, next);
    // Розклад кампейну на паузі змінюється лише відновленням (`resume` з новою датою).
    if (ruleChanged && row.status === 'paused') throw new AppError(409, 'GAME_PAUSED');
    const startsMoved = row.status === 'recruiting' && next.startsAt !== current.startsAt;
    if ((ruleChanged || startsMoved) && next.startsAt !== null && new Date(next.startsAt) <= now) {
      throw new AppError(422, 'GAME_IN_PAST');
    }
    // Чернетка: ні заборони, ні тривог (повна перевірка — при публікації).
    const changedTexts = row.status === 'draft' ? [] : changedGameFields(columns(next), row);
    if (row.status !== 'draft') assertGameTexts(columns(next), row);
    await assertNotTakenDown(tx, id, next);
    // Увімкнена знову автоматика діє лише для сесій від цієї миті (минулі не чіпає).
    const autoChanged = next.autoProgress !== current.autoProgress;
    // Змінився лише дизайн сторінки, автоматика чи показ у пошуку — для учасників гра не «оновлена».
    const quietOnly = (Object.keys(next) as (keyof GameInput)[]).every(
      (k) =>
        k === 'uiTheme' ||
        k === 'unlisted' ||
        k === 'autoProgress' ||
        k === 'showOnPartners' ||
        isDeepStrictEqual(next[k], current[k]),
    );
    await tx
      .update(games)
      .set({
        ...columns(next),
        ...(autoChanged ? { autoProgressSince: next.autoProgress ? now : null } : {}),
        ...(quietOnly ? keepUpdatedAt : {}),
      })
      .where(eq(games.id, id));
    // Під X-блокуванням гри (затвердження бере FOR SHARE) кількість учасників не зміниться.
    if (next.maxPlayers < current.maxPlayers && next.maxPlayers < (await activeCount(tx, id))) {
      throw new AppError(409, 'MAX_BELOW_MEMBERS');
    }
    const replace = {
      warnings: patch.contentWarningIds !== undefined,
      safety: patch.lines !== undefined || patch.veils !== undefined,
    };
    if (replace.warnings || replace.safety) await writeCatalogRefs(tx, id, next, replace);
    // Момент — після X-блокування: затвердження, якого чекали, вважається ранішим за правку.
    if (row.status !== 'draft') await recordTermChanges(tx, id, current, next, new Date());
    const ruleCancelled = ruleChanged
      ? await replaceRuleSessions(tx, { ...row, ...columns(next) }, now)
      : [];
    // Рядок гри заблоковано (X), тож паралельні заявки/затвердження чекають.
    const cancelled =
      row.status !== 'draft' && isRatingRaised(current.ageRating, next.ageRating)
        ? await applyAgeRatingRaise(tx, id, next.ageRating, now)
        : [];
    return { cancelled, current, next, ruleChanged, ruleCancelled, changedTexts };
  });
  const { cancelled, current, next, ruleChanged, ruleCancelled, changedTexts } = result;
  await logCancelled(db, cancelled, 'application.cancelled_age');
  await logEvent(db, {
    type: 'game.updated',
    userId,
    entityType: 'game',
    entityId: id,
    payload: {
      fields: Object.keys(patch).filter((k) => patch[k as keyof typeof patch] !== undefined),
    },
  });
  await syncTextAlerts(deps, { userId, source: 'game', entityId: id, fields: changedTexts });
  if (next.unlisted !== current.unlisted) await evictSitemap(deps);
  if (ruleChanged) await logRuleChanged(deps, userId, id, current, next);
  await logSessionsCancelled(db, userId, ruleCancelled, RULE_CHANGED_REASON);
  await markOwnChange(deps, userId, 'game', [id]);
  emitGameChanged(deps, id, 'details', 'watchers');
  if (ruleChanged) {
    await markGameSessionsViewed(deps, userId, id);
    emitGameChanged(deps, id, 'sessions', 'members');
  }
  pingCancelledApplications(deps, id, userId, cancelled);
  await syncChannelPost(deps, id);
  return gmView(deps, id);
}

/** Знімає згоду на показ закритої гри; для решти людей гра не «оновлена» (`updated_at` лишається). */
async function withdrawFromChannel(deps: AppDeps, userId: number, id: number): Promise<GameDto> {
  const { db } = deps;
  await db
    .update(games)
    .set({ showInChannel: false, updatedAt: sql`${games.updatedAt}` })
    .where(eq(games.id, id));
  await logEvent(db, {
    type: 'game.updated',
    userId,
    entityType: 'game',
    entityId: id,
    payload: { fields: ['showInChannel'] },
  });
  await syncChannelPost(deps, id);
  return gmView(deps, id);
}

// ---------- правило розкладу ----------

/**
 * Поля правила розкладу. Вікно початку — теж: його зміна, як і зміна часу, замінює майбутні
 * неперенесені сесії правила новими (з новим вікном).
 */
const RULE_FIELDS = [
  'startsAt',
  'durationMinutes',
  'startWindowMinutes',
  'recurrence',
  'weekdays',
] as const;
type Rule = Pick<GameInput, (typeof RULE_FIELDS)[number]>;

const pickRule = (g: Rule): Rule => ({
  startsAt: g.startsAt,
  durationMinutes: g.durationMinutes,
  startWindowMinutes: g.startWindowMinutes,
  recurrence: g.recurrence,
  weekdays: g.weekdays,
});

function isRuleChanged(a: Rule, b: Rule): boolean {
  return RULE_FIELDS.some((f) => JSON.stringify(a[f]) !== JSON.stringify(b[f]));
}

async function logRuleChanged(
  deps: AppDeps,
  userId: number,
  gameId: number,
  from: Rule,
  to: Rule,
  type: 'game.rule_changed' | 'game.converted_to_campaign' = 'game.rule_changed',
  kinds?: { fromKind: GameKind; toKind: GameKind },
): Promise<void> {
  await logEvent(deps.db, {
    type,
    userId,
    entityType: 'game',
    entityId: gameId,
    payload: { from: pickRule(from), to: pickRule(to), ...kinds },
  });
}

/**
 * Нове правило розкладу для майбутніх сесій (`PUT /api/games/:id/schedule`, кампанія чи модуль)
 * або «перетворити на кампанію чи модуль» (`POST /api/games/:id/convert-to-campaign`, лише
 * ваншот; `kind` у тілі — на що, без нього кампанія). Гра — `recruiting|started`; перша сесія нового
 * правила — у майбутньому. Майбутні неперенесені сесії правила замінюються новими;
 * перенесені, скасовані й завершені лишаються.
 */
export async function changeScheduleRule(
  deps: AppDeps,
  userId: number,
  id: number,
  body: unknown,
  mode: 'schedule' | 'convert',
): Promise<GameDto> {
  const { db } = deps;
  const input = scheduleRuleInputSchema.parse(body);
  // Перше читання — лише доступ (404/403) і швидкі відмови; рішення — на свіжому рядку нижче.
  const { row: seen } = await loadOwned(deps, userId, id);
  const check = (row: GameRow) => {
    if (row.status !== 'recruiting' && row.status !== 'started') {
      throw new AppError(409, 'GAME_INVALID_TRANSITION');
    }
    if (mode === 'convert' ? row.kind !== 'oneshot' : !isSeriesKind(row.kind)) {
      throw new AppError(409, 'GAME_INVALID_TRANSITION');
    }
  };
  check(seen);
  if (mode === 'convert' && input.recurrence === 'none') {
    throw new AppError(400, 'VALIDATION', { reason: 'RECURRENCE_REQUIRED' });
  }
  // Тип змінює лише перетворення ваншота; у «Змінити розклад» поле — помилка клієнта.
  if (mode === 'schedule' && input.kind !== undefined) {
    throw new AppError(400, 'VALIDATION', { field: 'kind' });
  }
  const targetKind: GameKind = mode === 'convert' ? (input.kind ?? 'campaign') : seen.kind;
  await ruleHooks.beforeWrite?.(id);
  const now = new Date();
  const { current, next, ruleCancelled } = await db.transaction(async (tx) => {
    // Свіжий рядок під X-блокуванням: паралельний PATCH (тривалість, поля) чи перехід
    // статусу не загубляться й не будуть перезаписані значеннями з першого читання.
    const [row] = await tx.select().from(games).where(eq(games.id, id)).for('update');
    if (!row) throw new AppError(404, 'NOT_FOUND');
    check(row);
    const current = toInput(row, await catalogRefsOf(tx, id));
    const next = gameInputSchema(row.timezone).parse({
      ...current,
      kind: mode === 'convert' ? targetKind : row.kind,
      startsAt: input.startsAt,
      durationMinutes: input.durationMinutes ?? current.durationMinutes,
      startWindowMinutes:
        input.startWindowMinutes !== undefined
          ? input.startWindowMinutes
          : current.startWindowMinutes,
      recurrence: input.recurrence,
      weekdays: input.weekdays,
    });
    if (new Date(input.startsAt) <= now) throw new AppError(422, 'GAME_IN_PAST');
    const set = { kind: next.kind, ...pickRule(next), startsAt: new Date(input.startsAt) };
    await tx.update(games).set(set).where(eq(games.id, id));
    const ruleCancelled = await replaceRuleSessions(tx, { ...row, ...set }, now);
    return { current, next, ruleCancelled };
  });
  await logRuleChanged(
    deps,
    userId,
    id,
    current,
    next,
    mode === 'convert' ? 'game.converted_to_campaign' : 'game.rule_changed',
    mode === 'convert' ? { fromKind: 'oneshot', toKind: targetKind } : undefined,
  );
  await logSessionsCancelled(db, userId, ruleCancelled, RULE_CHANGED_REASON);
  await markOwnChange(deps, userId, 'game', [id]);
  await markGameSessionsViewed(deps, userId, id);
  sessionsChanged(deps, id);
  await syncChannelPost(deps, id);
  return gmView(deps, id);
}

/**
 * «Зробити кампанією» (`POST /api/games/:id/kind`, тіло `{ kind: 'campaign' }`): опублікований
 * модуль (`recruiting|started|paused`) стає кампанією. Модуль і кампанія поводяться однаково,
 * тож розклад, сесії, учасники й заявки не змінюються — лише назва типу. Зворотний перехід і
 * будь-які інші — лише в чернетці (звичайне редагування). Учасники отримують сповіщення
 * `game.converted_to_campaign`.
 */
export async function changeGameKind(
  deps: AppDeps,
  userId: number,
  id: number,
  body: unknown,
): Promise<GameDto> {
  const { db } = deps;
  const input = gameKindChangeSchema.parse(body ?? {});
  const { row } = await loadOwned(deps, userId, id);
  const allowed = (r: Pick<GameRow, 'status' | 'kind'>) =>
    r.kind === 'module' &&
    (r.status === 'recruiting' || r.status === 'started' || r.status === 'paused');
  if (!allowed(row)) throw new AppError(409, 'GAME_INVALID_TRANSITION');
  // Умова за поточним типом і статусом — захист від гонки (повторне натискання → 409).
  const [res] = await db
    .update(games)
    .set({ kind: input.kind })
    .where(
      and(
        eq(games.id, id),
        eq(games.kind, 'module'),
        inArray(games.status, ['recruiting', 'started', 'paused']),
      ),
    );
  if (res.affectedRows === 0) throw new AppError(409, 'GAME_INVALID_TRANSITION');
  await logEvent(db, {
    type: 'game.converted_to_campaign',
    userId,
    entityType: 'game',
    entityId: id,
    payload: { fromKind: 'module', toKind: input.kind },
  });
  await markOwnChange(deps, userId, 'game', [id]);
  await syncChannelPost(deps, id);
  return gmView(deps, id);
}

/** Скасовані разом зі зміною гри `pending`-заявки: пінг майстру й авторам. */
function pingCancelledApplications(
  deps: AppDeps,
  gameId: number,
  gmUserId: number,
  cancelled: CancelledApplication[],
): void {
  if (cancelled.length === 0) return;
  applicationsChanged(deps, gameId, [gmUserId, ...cancelled.map((c) => c.userId)]);
}

/** Прості переходи (без тіла); `pause`/`resume` — окремі `pauseGame`/`resumeGame`. */
type PlainAction = Exclude<GameAction, 'pause' | 'resume'>;

const TRANSITIONS: Record<
  PlainAction,
  {
    from: GameStatus[];
    to: GameStatus;
    stamp: 'publishedAt' | 'startedAt' | 'finishedAt' | 'cancelledAt';
  }
> = {
  publish: { from: ['draft'], to: 'recruiting', stamp: 'publishedAt' },
  start: { from: ['recruiting'], to: 'started', stamp: 'startedAt' },
  finish: { from: ['started', 'paused'], to: 'finished', stamp: 'finishedAt' },
  cancel: {
    from: ['draft', 'recruiting', 'started', 'paused'],
    to: 'cancelled',
    stamp: 'cancelledAt',
  },
};

const EVENT: Record<PlainAction, EventType> = {
  publish: 'game.published',
  start: 'game.started',
  finish: 'game.finished',
  cancel: 'game.cancelled',
};

/** Активні учасники гри (`left_at IS NULL`). */
async function activeCount(tx: Tx, gameId: number): Promise<number> {
  const [r] = await tx
    .select({ n: count() })
    .from(gameMembers)
    .where(and(eq(gameMembers.gameId, gameId), isNull(gameMembers.leftAt)));
  return r?.n ?? 0;
}

/**
 * «Завершити гру» для ваншота завершує й його єдину сесію (`scheduled` → `done`). Сесію,
 * якої ще немає (гру опубліковано до матеріалізації), спершу створюємо з правила. Сесія з
 * приблизним часом: на явне «Завершити гру» майстра (`strictWindow`) → 409
 * `SESSION_TIME_APPROXIMATE` (спершу уточнити час); інакше (закриття «мертвої» гри) вікно, що
 * вже почалося, → `done` (`startsAt` лишається початком вікна), а вікно цілком у майбутньому
 * лишається `scheduled` — його скасує `cancelFutureSessions` з причиною завершення гри.
 */
async function finishOneshotSession(
  tx: Tx,
  row: GameRow,
  now: Date,
  strictWindow: boolean,
): Promise<number[]> {
  await materializeForRow(tx, row, now, row.startsAt ?? undefined);
  const open = await tx
    .select({
      id: gameSessions.id,
      startsAt: gameSessions.startsAt,
      startWindowMinutes: gameSessions.startWindowMinutes,
    })
    .from(gameSessions)
    .where(and(eq(gameSessions.gameId, row.id), eq(gameSessions.status, 'scheduled')))
    .for('update');
  if (open.length === 0) return [];
  const approximate = open.filter((s) => s.startWindowMinutes !== null);
  // Явне завершення майстром: сесію з приблизним часом спершу уточнити (як `finishSession`).
  if (strictWindow && approximate[0]) {
    throw new AppError(409, 'SESSION_TIME_APPROXIMATE', { sessionId: approximate[0].id });
  }
  const ids = open
    .filter((s) => s.startWindowMinutes === null || s.startsAt <= now)
    .map((s) => s.id);
  if (ids.length === 0) return [];
  await tx
    .update(gameSessions)
    .set({ status: 'done', doneAt: now })
    .where(and(inArray(gameSessions.id, ids), eq(gameSessions.status, 'scheduled')));
  return ids;
}

/**
 * Перехід статусу. Старт з меншою за мінімум кількістю учасників дозволено — у відповіді
 * `warning: 'BELOW_MIN_PLAYERS'`. Скасування й завершення скасовують `pending`-заявки
 * (`game_cancelled` / `game_finished`).
 */
export async function transitionGame(
  deps: AppDeps,
  userId: number,
  id: number,
  action: GameAction,
  body?: unknown,
): Promise<GameTransitionDto> {
  // Лише майстер гри (адміністрація й модератори — теж 403, якщо це не їхня гра).
  const { row } = await loadOwned(deps, userId, id);
  if (action === 'pause') return pauseGame(deps, userId, row, body);
  if (action === 'resume') return resumeGame(deps, userId, row, body);
  return applyTransition(deps, userId, row, action, { strictWindow: true });
}

// ---------- пауза кампейну ----------

/**
 * «Поставити на паузу» (`POST /api/games/:id/pause`, тіло `{ reason, note? }`): лише кампанія
 * в `recruiting|started`. Майбутні `scheduled` сесії → `cancelled` (`campaign_paused`);
 * минулі, уже скасовані й завершені сесії, склад учасників — без змін. `pending`-заявки
 * лишаються `pending` (майстер вирішить після відновлення); нові заявки й затвердження —
 * 409 `GAME_PAUSED`. Позначки «мертва»/«підозріла» знімаються (детектор паузу не перевіряє).
 */
async function pauseGame(
  deps: AppDeps,
  userId: number,
  row: GameRow,
  body: unknown,
): Promise<GameTransitionDto> {
  const { db } = deps;
  const id = row.id;
  const input = pauseInputSchema.parse(body ?? {});
  if (row.status !== 'recruiting' && row.status !== 'started') {
    throw new AppError(409, 'GAME_INVALID_TRANSITION');
  }
  if (!isSeriesKind(row.kind)) throw new AppError(409, 'GAME_INVALID_TRANSITION');
  const now = new Date();
  const cancelledSessions = await db.transaction(async (tx) => {
    // Умова за поточним статусом захищає від гонки двох переходів (повторна пауза → 409).
    const [res] = await tx
      .update(games)
      .set({
        status: 'paused',
        pausedAt: now,
        pauseReason: input.reason,
        pauseNote: input.note,
        deadAt: null,
        suspiciousAt: null,
      })
      .where(
        and(eq(games.id, id), eq(games.status, row.status), inArray(games.kind, [...SERIES_KINDS])),
      );
    if (res.affectedRows === 0) throw new AppError(409, 'GAME_INVALID_TRANSITION');
    return cancelFutureSessions(tx, [id], now, CAMPAIGN_PAUSED_REASON);
  });
  await logEvent(db, {
    type: 'game.paused',
    userId,
    entityType: 'game',
    entityId: id,
    payload: { from: row.status, to: 'paused', reason: input.reason, note: input.note },
  });
  await logSessionsCancelled(db, userId, cancelledSessions, CAMPAIGN_PAUSED_REASON);
  await markOwnChange(deps, userId, 'game', [id]);
  await markGameSessionsViewed(deps, userId, id);
  sessionsChanged(deps, id);
  await syncChannelPost(deps, id);
  return gmView(deps, id);
}

/**
 * «Відновити» / «Оголосити донабір» (`POST /api/games/:id/resume`, тіло
 * `{ startsAt, recruit }`): `paused` → `started`, `showWhenFull = recruit`. Правило розкладу
 * (дні тижня, частота, тривалість) лишається, перезапускається від `startsAt`: ціла хвилина,
 * у майбутньому (інакше 422 `GAME_IN_PAST`, як у публікації й зміні розкладу), день тижня — з
 * `weekdays` у поясі гри (інакше 400 `VALIDATION` з issue по `weekdays`). Пауза, що почалась
 * у `recruiting` (`startedAt` ще немає), — це й старт гри: як і `start`, з меншою за мінімум
 * кількістю учасників у відповіді `warning: 'BELOW_MIN_PLAYERS'`.
 */
async function resumeGame(
  deps: AppDeps,
  userId: number,
  seen: GameRow,
  body: unknown,
): Promise<GameTransitionDto> {
  const { db } = deps;
  const id = seen.id;
  const input = resumeInputSchema.parse(body ?? {});
  if (seen.status !== 'paused') throw new AppError(409, 'GAME_INVALID_TRANSITION');
  const now = new Date();
  if (new Date(input.startsAt) <= now) {
    throw new AppError(422, 'GAME_IN_PAST');
  }
  const { startsAt, belowMin } = await db.transaction(async (tx) => {
    const [row] = await tx.select().from(games).where(eq(games.id, id)).for('update');
    if (!row || row.status !== 'paused') throw new AppError(409, 'GAME_INVALID_TRANSITION');
    // Перевіряємо лише те, що змінює відновлення: день `startsAt` має входити в `weekdays`
    // щотижневого правила (у поясі гри). Решту гри не валідуємо — застарілі поля (напр.
    // http-посилання з давніх даних) не мають блокувати відновлення.
    assertRuleWeekday(row, input.startsAt);
    const set = {
      status: 'started' as const,
      startsAt: new Date(input.startsAt),
      showWhenFull: input.recruit,
      startedAt: row.startedAt ?? now,
      pausedAt: null,
      pauseReason: null,
      pauseNote: null,
      // Від відновлення рахується давність гри: довга пауза не робить її «мертвою» одразу.
      resumedAt: now,
    };
    await tx.update(games).set(set).where(eq(games.id, id));
    await restartRuleAfterPause(tx, { ...row, ...set }, now);
    // Пауза з набору: відновлення — перший старт гри (попередження, як у `start`).
    const belowMin = row.startedAt === null && (await activeCount(tx, id)) < row.minPlayers;
    return { startsAt: input.startsAt, belowMin };
  });
  await logEvent(db, {
    type: 'game.resumed',
    userId,
    entityType: 'game',
    entityId: id,
    payload: { from: 'paused', to: 'started', startsAt, recruit: input.recruit },
  });
  await markOwnChange(deps, userId, 'game', [id]);
  await markGameSessionsViewed(deps, userId, id);
  sessionsChanged(deps, id);
  await syncChannelPost(deps, id);
  const view = await gmView(deps, id);
  return belowMin ? { ...view, warning: 'BELOW_MIN_PLAYERS' } : view;
}

/**
 * День першої сесії після паузи — один із днів щотижневого правила в поясі гри; інакше
 * 400 `VALIDATION` з issue по `weekdays` (як у `gameInputSchema`).
 */
function assertRuleWeekday(
  row: Pick<GameRow, 'recurrence' | 'weekdays' | 'timezone'>,
  startsAt: string,
): void {
  if (row.recurrence !== 'weekly' && row.recurrence !== 'biweekly') return;
  const wd = toZoned(new Date(startsAt), row.timezone).weekday;
  if (row.weekdays.includes(wd)) return;
  throw new ZodError([
    {
      code: 'custom',
      path: ['weekdays'],
      message: 'Weekdays must include the weekday of startsAt',
      input: startsAt,
    },
  ]);
}

/** Закриття адміністрацією (вкладка «Мертві ігри»): хто й що ще записати в транзакції переходу. */
export interface AdminClose {
  /** Записи журналу модерації й сповіщення майстру — у транзакції самого переходу. */
  inTx: (tx: Tx, now: Date) => Promise<void>;
}

/** Додаткові умови переходу. */
export interface TransitionOptions {
  /** Закриття адміністрацією (див. `AdminClose`). */
  admin?: AdminClose;
  /**
   * Явне «Завершити гру» майстра: ваншот із сесією з приблизним часом → 409
   * `SESSION_TIME_APPROXIMATE`. Без нього (закриття «мертвої» гри) вікно розв'язується саме.
   */
  strictWindow?: boolean;
  /**
   * Автоматика за розкладом (План 80, `auto-progress.ts`): подія — без автора й з `auto`, майстер
   * отримує окреме сповіщення. `inTx` — у транзакції переходу, коли рядок гри вже заблоковано:
   * перевірка за свіжими даними (виняток скасовує все) і сповіщення.
   */
  auto?: { inTx: (tx: Tx, now: Date, doneSessionIds: number[]) => Promise<void> };
}

/**
 * Перехід статусу гри від імені майстра (`actorId`) або адміністрації (`admin`: подія — без
 * автора й з `closedByAdmin`, гра — з позначкою `closed_by_admin`). Завершення й скасування
 * знімають позначки «мертва»/«підозріла».
 */
export async function applyTransition(
  deps: AppDeps,
  actorId: number,
  row: GameRow,
  action: PlainAction,
  { admin, auto, strictWindow = false }: TransitionOptions = {},
): Promise<GameTransitionDto> {
  const { db } = deps;
  const id = row.id;
  const userId = actorId;
  const t = TRANSITIONS[action];
  if (!t.from.includes(row.status)) throw new AppError(409, 'GAME_INVALID_TRANSITION');
  const now = new Date();
  if (action === 'publish') {
    // Чернетку без дати старту не опублікувати.
    if (row.startsAt === null) throw new AppError(422, 'GAME_START_REQUIRED');
    if (row.startsAt <= now) throw new AppError(422, 'GAME_IN_PAST');
  }
  const endReason =
    action === 'cancel' ? 'game_cancelled' : action === 'finish' ? 'game_finished' : null;
  const ends = endReason
    ? { deadAt: null, suspiciousAt: null, ...(admin ? { closedByAdmin: true } : {}) }
    : {};
  const { cancelled, belowMin, doneSessionIds, cancelledSessions } = await db.transaction(
    async (tx) => {
      // Умова за поточним статусом захищає від гонки двох переходів.
      const [res] = await tx
        .update(games)
        .set({ status: t.to, [t.stamp]: now, ...ends })
        .where(
          and(
            eq(games.id, id),
            eq(games.status, row.status),
            // Паралельний PATCH міг прибрати дату чернетки — тоді не публікуємо.
            action === 'publish' ? isNotNull(games.startsAt) : undefined,
            // Майстер міг щойно вимкнути автоматику.
            auto ? isNotNull(games.autoProgressSince) : undefined,
          ),
        );
      if (res.affectedRows === 0) throw new AppError(409, 'GAME_INVALID_TRANSITION');
      if (action === 'publish') {
        // Чернетку не перевіряли: усі тексти — на свіжому рядку (він уже під X-блокуванням).
        const [fresh] = await tx.select().from(games).where(eq(games.id, id)).for('update');
        assertGameTexts(fresh!);
        if (row.clonedFrom !== null) await enqueuePlayAgain(tx, id);
      }
      // Публікація й старт зсувають вікно сесій (рядок гри вже під X-блокуванням).
      if (action === 'publish' || action === 'start') {
        await materializeForRow(tx, { ...row, status: t.to }, now);
      }
      // Почати гру можна лише з точним часом найближчої сесії (майстер спершу уточнює час).
      // Автоматика починає гру саме тоді, коли точний час уже настав (перевіряє `auto.inTx`).
      if (action === 'start' && !auto) await assertNearestSessionPinned(tx, id, now);
      const doneSessionIds =
        action === 'finish' && row.kind === 'oneshot'
          ? await finishOneshotSession(tx, row, now, strictWindow)
          : [];
      const belowMin = action === 'start' && (await activeCount(tx, id)) < row.minPlayers;
      const cancelled: CancelledApplication[] = endReason
        ? await cancelPendingForGames(tx, [id], now, endReason)
        : [];
      // Майбутні сесії завершеної/скасованої гри скасовуються; минулі `scheduled` лишаються
      // (крім скасованого ваншота — його сесія скасовується завжди).
      const cancelledSessions = endReason
        ? await cancelFutureSessions(tx, [id], now, endReason)
        : [];
      if (admin) await admin.inTx(tx, now);
      if (auto) await auto.inTx(tx, now, doneSessionIds);
      return { cancelled, belowMin, doneSessionIds, cancelledSessions };
    },
  );
  // Закриття адміністрацією: подія без автора (учасники не бачать, хто з персоналу закрив),
  // майстер отримує окреме `game.closed_by_admin` замість `game.*` з події.
  const eventUserId = admin || auto ? null : userId;
  await logEvent(db, {
    type: EVENT[action],
    userId: eventUserId,
    entityType: 'game',
    entityId: id,
    payload: {
      from: row.status,
      to: t.to,
      ...(admin ? { closedByAdmin: true } : {}),
      ...(auto ? { auto: true } : {}),
      ...(action === 'cancel' ? cancelledGameTime(id, cancelledSessions) : {}),
    },
  });
  if (action === 'publish') await syncTextAlerts(deps, wholeGameTarget(userId, id));
  await logCancelled(db, cancelled, 'application.cancelled_game');
  for (const sessionId of doneSessionIds) {
    await logEvent(db, {
      type: 'session.done',
      userId: eventUserId,
      entityType: 'session',
      entityId: sessionId,
      payload: { gameId: id, present: [], absent: [], reason: 'game_finished' },
    });
  }
  if (endReason) await logSessionsCancelled(db, eventUserId, cancelledSessions, endReason);
  if (!admin && !auto) {
    await markOwnChange(deps, userId, 'game', [id]);
    await markGameSessionsViewed(deps, userId, id);
  }
  // Публікація: учасників ще немає — лише `details` (інші вкладки майстра).
  if (action === 'publish') emitGameChanged(deps, id, 'details', 'watchers');
  else sessionsChanged(deps, id);
  pingCancelledApplications(deps, id, row.gmUserId, cancelled);
  if (action === 'cancel') closeMembersRoom(deps, id);
  await syncChannelPost(deps, id);
  const view = await gmView(deps, id);
  return belowMin ? { ...view, warning: 'BELOW_MIN_PLAYERS' } : view;
}

export async function getGameView(deps: AppDeps, viewer: Viewer, id: number): Promise<GameViewDto> {
  const l = await loadOne(deps, id);
  if (!l) throw new AppError(404, 'NOT_FOUND');
  const now = new Date();
  const dto = toGameDto(l, await catalogRefsOf(deps.db, id), now);
  const shown = toGameView(dto, l.row.gmUserId, viewer, false, now);
  if (!shown) throw new AppError(404, 'NOT_FOUND');
  if (isRestrictedGame(shown)) return shown;
  const clubs = l.clubs;
  const venue = await visibleGameVenue(
    deps.db,
    { id, status: l.row.status, format: l.row.format, city: l.row.city },
    viewer?.userId === l.row.gmUserId,
    now,
  );
  const welcome = {
    ...((await gmWelcomesNewcomers(deps, l.row.gmUserId))
      ? { gmWelcomesNewcomers: true as const }
      : {}),
    // Клуби гри (План 84) — лише видимі.
    ...(clubs ? { clubs } : {}),
    // Заклад гри (План 86): відхилений і примітки — лише майстрові.
    ...(venue ? { venue } : {}),
  };
  const base = { ...shown, ...welcome };
  // Стосунок (4 запити) — лише для автентифікованого глядача з повним видом.
  if (!viewer) return base;
  const [rel, blocks, seen] = await Promise.all([
    viewerRelation(deps, l.row, viewer.userId),
    blockMarks(deps, l.row, viewer.userId),
    seenFor(deps, viewer.userId, 'game', [l.row]),
  ]);
  const view =
    rel.relation === 'member'
      ? { ...(toGameView(dto, l.row.gmUserId, viewer, true, now) ?? shown), ...welcome }
      : base;
  // Відкриття деталей — перегляд саме завантаженої версії (зміна після завантаження
  // лишиться «оновленням»); `seen` у відповіді — стан ДО цього запиту.
  try {
    await markViewed(deps, viewer.userId, 'game', [id], l.row.updatedAt);
  } catch (err) {
    // Перегляд — побічний ефект: його збій не ламає показ гри.
    logger.error({ err }, '[views] mark game viewed failed');
  }
  return {
    ...view,
    ...(rel.relation === 'gm' ? { channelPost: await channelPostDto(deps, id) } : {}),
    viewer: rel,
    ...blocks,
    seen: seen.get(id) ?? 'new',
  };
}

/** Позначка майстра «Радий новачкам» (План 69). */
async function gmWelcomesNewcomers(deps: AppDeps, gmUserId: number): Promise<boolean> {
  const [p] = await deps.db
    .select({ on: userProfiles.welcomesNewcomers })
    .from(userProfiles)
    .where(eq(userProfiles.userId, gmUserId));
  return p?.on === true;
}

/** Стосунок автентифікованого глядача до гри (див. `GameViewerDto`). */
async function viewerRelation(deps: AppDeps, g: GameRow, userId: number): Promise<GameViewerDto> {
  const none = (relation: GameViewerDto['relation']) => ({ relation, applicationId: null });
  if (g.gmUserId === userId) return none('gm');
  const { db } = deps;
  const [memberships, [app], [ban], [black]] = await Promise.all([
    db
      .select({ id: gameMembers.id, leftAt: gameMembers.leftAt, role: gameMembers.role })
      .from(gameMembers)
      .where(and(eq(gameMembers.gameId, g.id), eq(gameMembers.userId, userId))),
    db
      .select({ id: gameApplications.id })
      .from(gameApplications)
      .where(
        and(
          eq(gameApplications.gameId, g.id),
          eq(gameApplications.userId, userId),
          eq(gameApplications.status, 'pending'),
        ),
      ),
    db
      .select({ id: gameBans.userId })
      .from(gameBans)
      .where(and(eq(gameBans.gameId, g.id), eq(gameBans.userId, userId))),
    db
      .select({ id: gmBlacklist.userId })
      .from(gmBlacklist)
      .where(and(eq(gmBlacklist.gmUserId, g.gmUserId), eq(gmBlacklist.userId, userId))),
  ]);
  const active = memberships.find((r) => r.leftAt === null);
  if (active) {
    // Співмайстер (План 70) — учасник із правом на розклад.
    return active.role === 'co_gm' ? { ...none('member'), coGm: true } : none('member');
  }
  // Колишній учасник (вийшов, виключений, забанений) — може мати «вихідні» оцінки.
  const former = memberships.length > 0 ? { wasMember: true as const } : {};
  if (app) return { relation: 'pending', applicationId: app.id, ...former };
  if (ban) return { ...none('banned'), ...former };
  if (black) return { ...none('blacklisted'), ...former };
  return { ...none('none'), ...former };
}

/** Статуси, у яких у грі «грають» — лише для них є попередження про заблокованого гравця. */
const PLAYED_STATUSES: GameStatus[] = ['recruiting', 'started', 'paused'];

/**
 * Позначки для того, хто сам когось заблокував: майстра цієї гри (`blockedGm`) чи когось із
 * `pending`-заявників або активних учасників (`blockedPlayer`, без імені). Майстру гри — нічого.
 * Блокування не має ставати способом стежити за людиною, тож гра, що вже не триває, попередження
 * не дає (схована з профілю — дає, теж без імені). Один запит від власного списку глядача.
 */
async function blockMarks(
  deps: AppDeps,
  g: GameRow,
  userId: number,
): Promise<Pick<GameDto, 'blockedGm' | 'blockedPlayer'>> {
  if (g.gmUserId === userId) return {};
  const { db } = deps;
  const one = { one: sql`1` };
  const plays = or(
    exists(
      db
        .select(one)
        .from(gameMembers)
        .where(
          and(
            eq(gameMembers.gameId, g.id),
            eq(gameMembers.userId, gmBlacklist.userId),
            isNull(gameMembers.leftAt),
          ),
        ),
    ),
    exists(
      db
        .select(one)
        .from(gameApplications)
        .where(
          and(
            eq(gameApplications.gameId, g.id),
            eq(gameApplications.userId, gmBlacklist.userId),
            eq(gameApplications.status, 'pending'),
          ),
        ),
    ),
  );
  const isGm = eq(gmBlacklist.userId, g.gmUserId);
  const rows = await db
    .selectDistinct({ gm: sql<number>`${isGm}` })
    .from(gmBlacklist)
    .where(
      and(
        eq(gmBlacklist.gmUserId, userId),
        PLAYED_STATUSES.includes(g.status) ? or(isGm, plays) : isGm,
      ),
    );
  return {
    ...(rows.some((r) => Number(r.gm) === 1) ? { blockedGm: true as const } : {}),
    ...(rows.some((r) => Number(r.gm) === 0) ? { blockedPlayer: true as const } : {}),
  };
}

/** «Мої ігри»: усі ігри майстра в усіх статусах. */
export async function listMyGames(deps: AppDeps, userId: number): Promise<MyGameCardDto[]> {
  return myGameCards(deps, userId, await loadGames(deps, eq(games.gmUserId, userId)));
}

/** Сторінка минулих ігор майстра одного статусу, новіші першими (на одну більше — чи є далі). */
async function myFinishedGames(
  deps: AppDeps,
  userId: number,
  status: FinishedGameStatus,
  before: number | undefined,
): Promise<{ loaded: Loaded[]; next: number | null }> {
  const loaded = await loadGames(
    deps,
    and(
      eq(games.gmUserId, userId),
      eq(games.status, status),
      before === undefined ? undefined : lt(games.id, before),
    ),
    [desc(games.id)],
    MY_GAMES_PAGE + 1,
  );
  const more = loaded.length > MY_GAMES_PAGE;
  if (more) loaded.pop();
  return { loaded, next: more ? loaded.at(-1)!.row.id : null };
}

/**
 * «Мої ігри» майстра (План 77): поточні — усі (з ними працюють щодня); завершені й скасовані —
 * перша сторінка кожного статусу, курсори й повні лічильники.
 */
export async function myGamesOverview(deps: AppDeps, userId: number): Promise<MyGamesOverviewDto> {
  const [counts, live, ...pages] = await Promise.all([
    deps.db
      .select({ status: games.status, n: count() })
      .from(games)
      .where(and(eq(games.gmUserId, userId), inArray(games.status, [...FINISHED_GAME_STATUSES])))
      .groupBy(games.status),
    loadGames(
      deps,
      and(eq(games.gmUserId, userId), notInArray(games.status, [...FINISHED_GAME_STATUSES])),
    ),
    ...FINISHED_GAME_STATUSES.map((s) => myFinishedGames(deps, userId, s, undefined)),
  ]);
  const totals: MyGamesOverviewDto['totals'] = {};
  for (const c of counts) totals[c.status as FinishedGameStatus] = c.n;
  const more: MyGamesOverviewDto['more'] = {};
  FINISHED_GAME_STATUSES.forEach((s, i) => {
    const next = pages[i]!.next;
    if (next !== null) more[s] = next;
  });
  const loaded = [...live, ...pages.flatMap((p) => p.loaded)];
  return { items: await myGameCards(deps, userId, loaded), more, totals };
}

/** Наступна сторінка минулих ігор майстра статусу `status` — старіші за `before`. */
export async function myGamesHistory(
  deps: AppDeps,
  userId: number,
  query: unknown,
): Promise<MyGamesPageDto> {
  const { status, before } = myGamesHistoryQuerySchema.parse(query);
  const page = await myFinishedGames(deps, userId, status, before);
  return { items: await myGameCards(deps, userId, page.loaded), nextCursor: page.next };
}

async function myGameCards(
  deps: AppDeps,
  userId: number,
  loaded: Loaded[],
): Promise<MyGameCardDto[]> {
  const now = new Date();
  if (loaded.length === 0) return [];
  const pending = await deps.db
    .select({ gameId: gameApplications.gameId, n: count() })
    .from(gameApplications)
    .where(
      and(
        inArray(
          gameApplications.gameId,
          loaded.map((l) => l.row.id),
        ),
        eq(gameApplications.status, 'pending'),
      ),
    )
    .groupBy(gameApplications.gameId);
  const byGame = new Map(pending.map((p) => [p.gameId, p.n]));
  const anchors = await sessionAnchors(
    deps.db,
    loaded.map((l) => l.row.id),
  );
  const seen = await seenFor(
    deps,
    userId,
    'game',
    loaded.map((l) => l.row),
  );
  return loaded.map((l) => ({
    ...toCardDto(l, now),
    startsAt: iso(l.row.startsAt),
    minPlayers: l.row.minPlayers,
    memberCount: l.memberCount,
    pendingApplications: byGame.get(l.row.id) ?? 0,
    seen: seen.get(l.row.id) ?? 'new',
    staleness: stalenessOf(l.row, anchors.get(l.row.id), now),
    suspicious: l.row.suspiciousAt !== null,
    unlisted: l.row.unlisted,
  }));
}

/**
 * Статуси, що показуються в історії ігор профілю. Скасовані — теж, але лише опубліковані
 * (умова `publishedAt` нижче): скасована чернетка лишається приватною (R9).
 */
export const PROFILE_GAME_STATUSES: GameStatus[] = [
  'recruiting',
  'started',
  'paused',
  'finished',
  'cancelled',
];

/** Ігри користувача для публічного профілю (опубліковані; без чернеток). */
export async function listProfileGames(
  deps: AppDeps,
  userId: number,
  viewer: Viewer,
  /** Показувати й ігри, які власник сховав зі свого профілю (сам власник і персонал). */
  showHidden = false,
  /**
   * Сторінка (План 77): `offset` — скільки вже показано; `role` — лише один список. Береться на
   * одну гру більше, ніж `PROFILE_GAMES_PAGE`, — так видно, чи є ще.
   */
  page: { offset: number; role?: ProfileGameRole } = { offset: 0 },
): Promise<{
  asGm: (GameCardDto | RestrictedGameDto)[];
  asPlayer: (GameCardDto | RestrictedGameDto)[];
  gmMore: boolean;
  playerMore: boolean;
}> {
  const now = new Date();
  const order = [desc(games.startsAt), desc(games.id)];
  // Лише опубліковані: неопублікована гра (зокрема скасована чернетка) не показується.
  const published = and(inArray(games.status, PROFILE_GAME_STATUSES), isNotNull(games.publishedAt));
  // Сховане власником профілю — лише йому й персоналу; чужим глядачам і гостям відсікається тут.
  const visible = showHidden
    ? published
    : and(
        published,
        notExists(
          deps.db
            .select({ one: sql`1` })
            .from(hiddenProfileGames)
            .where(
              and(eq(hiddenProfileGames.userId, userId), eq(hiddenProfileGames.gameId, games.id)),
            ),
        ),
      );
  // Будь-яке членство — активне чи завершене виходом/виключенням/баном (історія гравця).
  const memberOf = deps.db
    .select({ id: gameMembers.gameId })
    .from(gameMembers)
    .where(eq(gameMembers.userId, userId));
  // Прихована з пошуку гра в профілі гравця — лише йому, персоналу, майстрові й учасникам гри.
  const viewerId = viewer?.userId ?? null;
  const playerVisible = showHidden
    ? visible
    : and(
        visible,
        viewerId === null
          ? eq(games.unlisted, false)
          : or(
              eq(games.unlisted, false),
              eq(games.gmUserId, viewerId),
              inArray(
                games.id,
                deps.db
                  .select({ id: gameMembers.gameId })
                  .from(gameMembers)
                  .where(eq(gameMembers.userId, viewerId)),
              ),
            ),
      );
  const take = PROFILE_GAMES_PAGE + 1;
  const [asGm, asPlayer] = await Promise.all([
    page.role === 'player'
      ? []
      : loadGames(
          deps,
          and(visible, eq(games.gmUserId, userId)),
          order,
          take,
          undefined,
          page.offset,
        ),
    page.role === 'gm'
      ? []
      : loadGames(
          deps,
          and(playerVisible, inArray(games.id, memberOf)),
          order,
          take,
          undefined,
          page.offset,
        ),
  ]);
  const view = (l: Loaded) => toCardView(toCardDto(l, now), l.row.gmUserId, viewer, now);
  return {
    asGm: asGm.slice(0, PROFILE_GAMES_PAGE).map(view),
    asPlayer: asPlayer.slice(0, PROFILE_GAMES_PAGE).map(view),
    gmMore: asGm.length > PROFILE_GAMES_PAGE,
    playerMore: asPlayer.length > PROFILE_GAMES_PAGE,
  };
}
