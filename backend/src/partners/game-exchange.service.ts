import { randomBytes } from 'node:crypto';
import {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  ne,
  notExists,
  notInArray,
  or,
  sql,
  sum,
  type SQL,
} from 'drizzle-orm';
import { checkPublicText } from '@nri/shared/text-guard';
import {
  GAME_FEED_DESCRIPTION_MAX,
  GAME_FEED_FORMAT,
  GAME_FEED_ITEMS_MAX,
  GAME_FEED_KEY_RE,
  GAME_FEED_MAX_BYTES,
  GAME_FEED_PULL_EVERY_MS,
  GAME_FEED_TIMEOUT_MS,
  GAME_FEED_VERSION,
  gameFeedItemSchema,
  gameFeedSchema,
  localDate,
  meetsAgeRating,
  PARTNER_GAMES_LIMIT,
  PARTNER_GAMES_SKIPPED_AGES,
  partnerFeedSettingsSchema,
  searchFiltersSchema,
  type AdminPartnerFeedDto,
  type GameFeedDto,
  type GameFeedItem,
  type GameFeedItemInput,
  type PartnerFeedError,
  type PartnerGamesDto,
  type SearchFilters,
} from '@nri/shared';
import type { AppDeps } from '../app.js';
import type { SessionUser } from '../auth/session.service.js';
import type { Db } from '../db/client.js';
import {
  externalGames,
  gameMembers,
  gameSystems,
  games,
  partnerFeedStats,
  partnerFeeds,
  partners,
  partnerships,
  textAlerts,
  users,
} from '../db/schema/index.js';
import {
  assertFetchableUrl,
  createSafeGet,
  SafeFetchError,
  type SafeFetchOptions,
} from '../http/safe-fetch.js';
import { AppError } from '../http/errors.js';
import { logger } from '../lib/logger.js';
import { listedGamePredicate } from '../games/games.search.js';
import { loadGames, toCardDto, viewerById } from '../games/games.service.js';
import { viewerAge } from '../games/games.visibility.js';
import { liveWhere, PARTNERS_TZ } from './partners.service.js';

/**
 * Обмін іграми з сайтами-партнерами (План 93). Діє лише з живою співпрацею `game_exchange`:
 * - наша стрічка — `GET /api/exchange/:key/games.json` (ключ видає адміністрація);
 * - стрічка партнера — забираємо раз на 30 хв (`pullPartnerFeeds`) безпечним завантаженням;
 * - чужі ігри — окремий блок у пошуку з тими самими фільтрами; перехід рахується.
 */

const SKIPPED_AGES = [...PARTNER_GAMES_SKIPPED_AGES];

export const PARTNER_FEEDS_JOB = 'partners.feeds-pull';
export const PARTNER_FEEDS_EVERY_MS = GAME_FEED_PULL_EVERY_MS;
const today = (now: Date) => localDate(now, PARTNERS_TZ);
const daysAgo = (now: Date, n: number) =>
  localDate(new Date(now.getTime() - n * 86_400_000), PARTNERS_TZ);
const newKey = () => randomBytes(16).toString('hex');

/** Партнери з живою співпрацею «Обмін іграми». */
function liveExchange(now: Date): SQL {
  return sql`exists (select 1 from ${partnerships} where ${partnerships.partnerId} = ${partnerFeeds.partnerId} and ${liveWhere('game_exchange', today(now))})`;
}

async function bump(db: Db, partnerId: number, now: Date, field: 'clicks' | 'pulls') {
  const col = field === 'clicks' ? partnerFeedStats.clicks : partnerFeedStats.pulls;
  await db
    .insert(partnerFeedStats)
    .values({ partnerId, day: today(now), [field]: 1 })
    .onDuplicateKeyUpdate({ set: { [field]: sql`${col} + 1` } });
}

// ---------- наша стрічка ----------

/** Наші ігри для стрічки: відкритий набір, згода майстра, без вікових 18+/21+ і без тривог тексту. */
export async function ourFeedItems(
  deps: Pick<AppDeps, 'db' | 'env'>,
  now: Date = new Date(),
): Promise<GameFeedItemInput[]> {
  const base = deps.env.PUBLIC_BASE_URL.replace(/\/+$/, '');
  const where = and(
    eq(games.status, 'recruiting'),
    eq(games.showOnPartners, true),
    // Як у пошуку: актуальна (не минулий ваншот), не «мертва», не прихована, опублікована.
    listedGamePredicate(now),
    isNotNull(games.publishedAt),
    // Заповнена гра — лише якщо майстер показує її й заповненою.
    or(
      eq(games.showWhenFull, true),
      sql`${games.maxPlayers} > (select count(*) from ${gameMembers} where ${gameMembers.gameId} = ${games.id} and ${gameMembers.leftAt} is null)`,
    ),
    eq(games.closedByAdmin, false),
    notInArray(games.ageRating, SKIPPED_AGES),
    notExists(
      deps.db
        .select({ one: sql`1` })
        .from(users)
        .where(
          and(
            eq(users.id, games.gmUserId),
            or(ne(users.status, 'active'), eq(users.isBanned, true)),
          ),
        ),
    ),
    notExists(
      deps.db
        .select({ one: sql`1` })
        .from(textAlerts)
        .where(
          and(
            eq(textAlerts.source, 'game'),
            eq(textAlerts.entityId, games.id),
            isNull(textAlerts.supersededAt),
            ne(textAlerts.adminState, 'false_alarm'),
          ),
        ),
    ),
  );
  const loaded = await loadGames(deps, where, [desc(games.id)], GAME_FEED_ITEMS_MAX);
  return loaded.map((l) => {
    const card = toCardDto(l, now);
    const r = l.row;
    const description = r.description.replace(/\s+/g, ' ').trim();
    return {
      id: String(r.id),
      url: `${base}/games/${r.id}?utm_source=exchange`,
      title: r.title,
      system: card.system?.name ?? card.systemOther ?? null,
      format: r.format,
      city: r.city,
      platform: r.platform,
      startsAt: card.nextSessionAt,
      seats: { free: card.freeSlots, total: card.maxPlayers },
      language: r.language,
      ageRating: r.ageRating,
      priceUah: r.priceUah ?? 0,
      gm: card.gm.nickname,
      description: description
        ? Array.from(description).slice(0, GAME_FEED_DESCRIPTION_MAX).join('')
        : null,
    };
  });
}

/**
 * `GET /api/exchange/:key/games.json`: стрічка для партнера. Невідомий ключ, вимкнений експорт
 * чи співпраця не діє — `null` (404). `count` — рахувати завантаження.
 */
export async function exportFeed(
  deps: Pick<AppDeps, 'db' | 'env'>,
  key: string,
  count: boolean,
  now: Date = new Date(),
): Promise<GameFeedDto | null> {
  if (!GAME_FEED_KEY_RE.test(key)) return null;
  const [feed] = await deps.db
    .select({ partnerId: partnerFeeds.partnerId })
    .from(partnerFeeds)
    .where(
      and(eq(partnerFeeds.exportKey, key), eq(partnerFeeds.exportEnabled, true), liveExchange(now)),
    );
  if (!feed) return null;
  if (count) await bump(deps.db, feed.partnerId, now, 'pulls');
  const base = deps.env.PUBLIC_BASE_URL.replace(/\/+$/, '');
  return {
    format: GAME_FEED_FORMAT,
    version: GAME_FEED_VERSION,
    source: { name: 'НРІ Асистент', url: base },
    generatedAt: now.toISOString(),
    items: await ourFeedItems(deps, now),
  };
}

// ---------- стрічка партнера ----------

/** Завантажує й розбирає JSON стрічки; невдача — `FeedPullError` лише з кодом. */
export type FeedFetcher = (url: URL) => Promise<unknown>;

export class FeedPullError extends Error {
  constructor(public readonly code: PartnerFeedError) {
    super(`feed pull failed: ${code}`);
    this.name = 'FeedPullError';
  }
}

/** Безпечне завантаження стрічки: лише https, 10 с, 2 МБ, до 2 перенаправлень, JSON. */
export function createFeedFetcher(opts: SafeFetchOptions = {}): FeedFetcher {
  const get = createSafeGet({
    ...opts,
    timeoutMs: GAME_FEED_TIMEOUT_MS,
    maxBytes: GAME_FEED_MAX_BYTES,
    maxRedirects: 2,
    userAgent: 'NRI-Assistant-Exchange/1.0',
    accept: 'application/json',
    acceptHeaders: (h) => /json/i.test(String(h['content-type'] ?? '')),
    body: 'buffer',
  });
  return async (url: URL) => {
    let body: Buffer | null;
    try {
      assertFetchableUrl(url, { allowedPorts: opts.allowedPorts });
      ({ body } = await get(url));
    } catch (err) {
      if (err instanceof SafeFetchError) throw new FeedPullError(err.reason);
      throw err;
    }
    try {
      return JSON.parse((body ?? Buffer.alloc(0)).toString('utf8')) as unknown;
    } catch {
      throw new FeedPullError('bad_format');
    }
  };
}

/** Текст гри, що перевіряється (як публічні тексти наших ігор). */
const feedTexts = (g: GameFeedItem): string[] =>
  [g.title, g.system, g.city, g.platform, g.gm, g.description].filter((t): t is string => !!t);

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');

const hostOf = (u: string | null): string | null => {
  if (!u) return null;
  try {
    return new URL(u).hostname
      .toLowerCase()
      .replace(/^www\./, '')
      .replace(/\.$/, '');
  } catch {
    return null;
  }
};

/** Посилання гри веде на сайт партнера: хост стрічки чи його сайту (або їхній піддомен). */
function sameSite(url: string, hosts: string[]): boolean {
  const h = hostOf(url);
  return !!h && hosts.some((x) => h === x || h.endsWith(`.${x}`));
}

/** Ігри стрічки, яку давно не вдається оновити, не показуємо як актуальні. */
const STALE_MS = 24 * 3_600_000;

/**
 * Забирає стрічку одного партнера й замінює його ігри: нові додаються, зниклі видаляються,
 * «приховано адміністрацією» зберігається. Повертає код помилки або `null`.
 */
export async function pullPartnerFeed(
  deps: Pick<AppDeps, 'db'> & { feedFetcher?: FeedFetcher },
  partnerId: number,
  url: string,
  now: Date = new Date(),
): Promise<PartnerFeedError | null> {
  const fetcher = deps.feedFetcher ?? defaultFetcher();
  let error: PartnerFeedError | null = null;
  let items: GameFeedItem[] = [];
  try {
    const raw = await fetcher(new URL(url));
    const head = gameFeedSchema.safeParse(raw);
    if (!head.success) throw new FeedPullError('bad_format');
    const [p] = await deps.db
      .select({ website: partners.websiteUrl })
      .from(partners)
      .where(eq(partners.id, partnerId));
    const hosts = [hostOf(url), hostOf(p?.website ?? null)].filter((h): h is string => !!h);
    const seen = new Set<string>();
    for (const it of head.data.items) {
      const parsed = gameFeedItemSchema.safeParse(it);
      if (!parsed.success || seen.has(parsed.data.id)) continue;
      // Посилання на чужий сайт не приймаємо: перехід веде лише на сайт партнера.
      if (!sameSite(parsed.data.url, hosts)) continue;
      seen.add(parsed.data.id);
      items.push(parsed.data);
      if (items.length >= GAME_FEED_ITEMS_MAX) break;
    }
  } catch (err) {
    error = err instanceof FeedPullError ? err.code : 'bad_format';
    if (!(err instanceof FeedPullError))
      logger.warn({ err, partnerId }, 'partner feed pull failed');
    items = [];
  }

  if (error === null) {
    const systems = await deps.db
      .select({ id: gameSystems.id, name: gameSystems.name, slug: gameSystems.slug })
      .from(gameSystems);
    const bySystem = new Map<string, number>();
    for (const s of systems) {
      bySystem.set(norm(s.name), s.id);
      bySystem.set(norm(s.slug), s.id);
    }
    await deps.db.transaction(async (tx) => {
      // Поки завантажували, адресу могли змінити чи імпорт вимкнути — тоді нічого не пишемо.
      const [cur] = await tx
        .select({ url: partnerFeeds.importUrl, on: partnerFeeds.importEnabled })
        .from(partnerFeeds)
        .where(eq(partnerFeeds.partnerId, partnerId))
        .for('update');
      if (!cur || cur.url !== url || !cur.on) return;
      for (const g of items) {
        const row = {
          url: g.url,
          title: g.title,
          systemName: g.system,
          systemId: g.system ? (bySystem.get(norm(g.system)) ?? null) : null,
          format: g.format,
          city: g.city,
          platform: g.platform,
          startsAt: g.startsAt ? new Date(Math.floor(Date.parse(g.startsAt) / 1000) * 1000) : null,
          seatsFree: Math.min(g.seats.free, g.seats.total),
          seatsTotal: g.seats.total,
          language: g.language,
          ageRating: g.ageRating,
          priceUah: g.priceUah,
          gmName: g.gm,
          description: g.description,
          textBlocked: feedTexts(g).some((t) => checkPublicText(t).verdict !== 'ok'),
          fetchedAt: now,
        };
        await tx
          .insert(externalGames)
          .values({ partnerId, extId: g.id, ...row })
          .onDuplicateKeyUpdate({ set: row });
      }
      const ids = items.map((g) => g.id);
      await tx
        .delete(externalGames)
        .where(
          and(
            eq(externalGames.partnerId, partnerId),
            ids.length ? notInArray(externalGames.extId, ids) : undefined,
          ),
        );
    });
  } else {
    await deps.db
      .delete(externalGames)
      .where(
        and(
          eq(externalGames.partnerId, partnerId),
          lt(externalGames.fetchedAt, new Date(now.getTime() - STALE_MS)),
        ),
      );
  }
  await deps.db
    .update(partnerFeeds)
    .set({ lastPullAt: now, lastError: error })
    .where(and(eq(partnerFeeds.partnerId, partnerId), eq(partnerFeeds.importUrl, url)));
  return error;
}

let fetcherCache: FeedFetcher | null = null;
const defaultFetcher = () => (fetcherCache ??= createFeedFetcher());

/** Задача раз на 30 хв: стрічки всіх партнерів із живим обміном і ввімкненим імпортом. */
export async function pullPartnerFeeds(
  deps: Pick<AppDeps, 'db'> & { feedFetcher?: FeedFetcher },
  now: Date = new Date(),
): Promise<number> {
  const feeds = await deps.db
    .select({ partnerId: partnerFeeds.partnerId, url: partnerFeeds.importUrl })
    .from(partnerFeeds)
    .where(
      and(
        eq(partnerFeeds.importEnabled, true),
        isNotNull(partnerFeeds.importUrl),
        liveExchange(now),
      ),
    );
  for (const f of feeds) {
    try {
      await pullPartnerFeed(deps, f.partnerId, f.url!, now);
    } catch (err) {
      // Збій одного партнера не зупиняє решту.
      logger.error({ err, partnerId: f.partnerId }, 'partner feed pull crashed');
    }
  }
  return feeds.length;
}

// ---------- блок у пошуку ----------

/** Фільтри пошуку, яких у чужих іграх немає: з ними блок не показується. */
function unsupported(f: SearchFilters): boolean {
  return !!(
    f.excludeSystemIds?.length ||
    f.genreIds?.length ||
    f.excludeGenreIds?.length ||
    f.kind ||
    (f.experience && f.experience !== 'any') ||
    f.excludePlatform ||
    f.sessionsEstimates?.length ||
    f.playStyles?.length ||
    f.excludeWarningIds?.length ||
    f.hasSafetyTools ||
    f.newcomers ||
    f.clubId !== undefined ||
    f.gmPublicIds?.length ||
    f.excludeGmPublicIds?.length ||
    f.calendar.mode !== 'off'
  );
}

/**
 * `POST /api/partner-games/search`: до 20 найближчих чужих ігор за тими самими фільтрами.
 * Ігри 16+ — лише тим, кому вже є 16 (як і наші); 18+ і 21+ не беремо взагалі.
 */
export async function searchPartnerGames(
  deps: AppDeps,
  user: SessionUser | undefined,
  body: unknown,
  now: Date = new Date(),
): Promise<PartnerGamesDto> {
  const f = searchFiltersSchema.parse(body ?? {});
  if (unsupported(f)) return { applicable: false, items: [] };
  const viewer = user ? await viewerById(deps, user.userId) : null;
  const age = viewerAge(viewer, now);
  const ages = ['none', '16+'].filter((a) => meetsAgeRating(age, a as 'none' | '16+'));
  const c: (SQL | undefined)[] = [
    eq(partnerFeeds.importEnabled, true),
    liveExchange(now),
    eq(externalGames.hidden, false),
    eq(externalGames.textBlocked, false),
    inArray(externalGames.ageRating, ages as ('none' | '16+')[]),
    or(isNull(externalGames.startsAt), gt(externalGames.startsAt, now)),
  ];
  if (f.systemIds?.length || f.otherSystem === 'only') {
    c.push(
      or(
        f.systemIds?.length ? inArray(externalGames.systemId, f.systemIds) : undefined,
        f.otherSystem === 'only'
          ? and(isNull(externalGames.systemId), isNotNull(externalGames.systemName))
          : undefined,
      ),
    );
  }
  if (f.otherSystem === 'exclude') c.push(isNotNull(externalGames.systemId));
  if (f.format) c.push(eq(externalGames.format, f.format));
  if (f.language) c.push(eq(externalGames.language, f.language));
  if (f.city) {
    const city = f.city.toLowerCase().replace(/['ʼ’]/g, '’');
    c.push(sql`replace(replace(lower(${externalGames.city}), '''', '’'), 'ʼ', '’') = ${city}`);
  }
  if (f.platform) c.push(sql`lower(${externalGames.platform}) = lower(${f.platform})`);
  if (f.ageRatings?.length) c.push(inArray(externalGames.ageRating, f.ageRatings));
  if (f.priceMode === 'free') c.push(eq(externalGames.priceUah, 0));
  else if (f.priceMode === 'paid') {
    c.push(gt(externalGames.priceUah, 0));
    if (f.priceMax !== undefined) c.push(lte(externalGames.priceUah, f.priceMax));
  } else if (f.priceMax !== undefined) {
    c.push(or(isNull(externalGames.priceUah), lte(externalGames.priceUah, f.priceMax)));
  }
  if (f.hasFreeSlots) c.push(gt(externalGames.seatsFree, 0));
  if (f.dateFrom) c.push(gte(externalGames.startsAt, new Date(f.dateFrom)));
  if (f.dateTo) c.push(lt(externalGames.startsAt, new Date(f.dateTo)));

  const rows = await deps.db
    .select({ g: externalGames, partner: partners.name })
    .from(externalGames)
    .innerJoin(partnerFeeds, eq(partnerFeeds.partnerId, externalGames.partnerId))
    .innerJoin(partners, eq(partners.id, externalGames.partnerId))
    .where(and(...c))
    .orderBy(
      sql`${externalGames.startsAt} is null`,
      asc(externalGames.startsAt),
      asc(externalGames.id),
    )
    .limit(PARTNER_GAMES_LIMIT);
  return {
    applicable: true,
    items: rows.map(({ g, partner }) => ({
      id: g.id,
      partner: { name: partner },
      title: g.title,
      system: g.systemName,
      format: g.format,
      city: g.city,
      platform: g.platform,
      startsAt: g.startsAt ? g.startsAt.toISOString() : null,
      seats: { free: g.seatsFree, total: g.seatsTotal },
      language: g.language,
      ageRating: g.ageRating,
      priceUah: g.priceUah,
      gm: g.gmName,
      description: g.description,
    })),
  };
}

/** `GET /api/partner-games/:id/go`: адреса гри на сайті партнера; `count` — рахувати перехід. */
export async function followPartnerGame(
  deps: Pick<AppDeps, 'db'>,
  id: number,
  count: boolean,
  now: Date = new Date(),
): Promise<string | null> {
  const [row] = await deps.db
    .select({ url: externalGames.url, partnerId: externalGames.partnerId })
    .from(externalGames)
    .innerJoin(partnerFeeds, eq(partnerFeeds.partnerId, externalGames.partnerId))
    .where(
      and(
        eq(externalGames.id, id),
        eq(externalGames.hidden, false),
        eq(externalGames.textBlocked, false),
        eq(partnerFeeds.importEnabled, true),
        liveExchange(now),
      ),
    );
  if (!row) return null;
  if (count) await bump(deps.db, row.partnerId, now, 'clicks');
  return row.url;
}

// ---------- адмінка ----------

async function assertPartner(db: Db, partnerId: number): Promise<void> {
  const [p] = await db.select({ id: partners.id }).from(partners).where(eq(partners.id, partnerId));
  if (!p) throw new AppError(404, 'NOT_FOUND');
}

/** `GET /api/admin/partners/:id/feed`. */
export async function getAdminFeed(
  deps: Pick<AppDeps, 'db'>,
  partnerId: number,
  now: Date = new Date(),
): Promise<AdminPartnerFeedDto> {
  await assertPartner(deps.db, partnerId);
  const [[feed], [live], list, [stats]] = await Promise.all([
    deps.db.select().from(partnerFeeds).where(eq(partnerFeeds.partnerId, partnerId)),
    deps.db
      .select({ id: partnerships.id })
      .from(partnerships)
      .where(and(eq(partnerships.partnerId, partnerId), liveWhere('game_exchange', today(now))))
      .limit(1),
    deps.db
      .select()
      .from(externalGames)
      .where(eq(externalGames.partnerId, partnerId))
      .orderBy(
        sql`${externalGames.startsAt} is null`,
        asc(externalGames.startsAt),
        asc(externalGames.id),
      ),
    deps.db
      .select({ clicks: sum(partnerFeedStats.clicks), pulls: sum(partnerFeedStats.pulls) })
      .from(partnerFeedStats)
      .where(
        and(eq(partnerFeedStats.partnerId, partnerId), gte(partnerFeedStats.day, daysAgo(now, 29))),
      ),
  ]);
  return {
    live: !!live,
    importUrl: feed?.importUrl ?? null,
    importEnabled: feed?.importEnabled ?? false,
    exportEnabled: feed?.exportEnabled ?? false,
    exportKey: feed?.exportKey ?? null,
    lastPullAt: feed?.lastPullAt ? feed.lastPullAt.toISOString() : null,
    lastError: feed?.lastError ?? null,
    games: list.map((g) => ({
      id: g.id,
      title: g.title,
      url: g.url,
      startsAt: g.startsAt ? g.startsAt.toISOString() : null,
      textBlocked: g.textBlocked,
      hidden: g.hidden,
      ageSkipped: (SKIPPED_AGES as string[]).includes(g.ageRating),
    })),
    stats: { clicks: Number(stats?.clicks ?? 0), pulls: Number(stats?.pulls ?? 0) },
  };
}

/**
 * `PUT /api/admin/partners/:id/feed`: адреса стрічки партнера й що ввімкнено. Увімкнений експорт
 * без ключа отримує ключ. Вимкнений імпорт чи інша адреса прибирають уже завантажені ігри.
 */
export async function saveFeedSettings(
  deps: Pick<AppDeps, 'db'>,
  partnerId: number,
  body: unknown,
  now: Date = new Date(),
): Promise<AdminPartnerFeedDto> {
  const input = partnerFeedSettingsSchema.parse(body ?? {});
  if (input.importUrl !== null) {
    try {
      assertFetchableUrl(new URL(input.importUrl));
    } catch (err) {
      if (err instanceof SafeFetchError) {
        throw new AppError(400, 'VALIDATION', { field: 'importUrl', reason: err.reason });
      }
      throw err;
    }
  }
  await assertPartner(deps.db, partnerId);
  await deps.db.transaction(async (tx) => {
    const [prev] = await tx
      .select()
      .from(partnerFeeds)
      .where(eq(partnerFeeds.partnerId, partnerId))
      .for('update');
    const exportKey = prev?.exportKey ?? (input.exportEnabled ? newKey() : null);
    const urlChanged = (prev?.importUrl ?? null) !== input.importUrl;
    await tx
      .insert(partnerFeeds)
      .values({ partnerId, ...input, exportKey })
      .onDuplicateKeyUpdate({
        set: {
          ...input,
          exportKey,
          ...(urlChanged ? { lastPullAt: null, lastError: null } : {}),
        },
      });
    if (urlChanged || !input.importEnabled || input.importUrl === null) {
      await tx.delete(externalGames).where(eq(externalGames.partnerId, partnerId));
    }
  });
  return getAdminFeed(deps, partnerId, now);
}

/** `POST /api/admin/partners/:id/feed/key`: новий ключ — старий перестає діяти. */
export async function rotateFeedKey(
  deps: Pick<AppDeps, 'db'>,
  partnerId: number,
  now: Date = new Date(),
): Promise<AdminPartnerFeedDto> {
  await assertPartner(deps.db, partnerId);
  await deps.db
    .insert(partnerFeeds)
    .values({ partnerId, exportKey: newKey() })
    .onDuplicateKeyUpdate({ set: { exportKey: newKey() } });
  return getAdminFeed(deps, partnerId, now);
}

/** `POST /api/admin/partners/:id/feed/pull`: забрати стрічку партнера зараз. */
export async function pullNow(
  deps: Pick<AppDeps, 'db'> & { feedFetcher?: FeedFetcher },
  partnerId: number,
  now: Date = new Date(),
): Promise<AdminPartnerFeedDto> {
  const feed = await getAdminFeed(deps, partnerId, now);
  if (!feed.live || !feed.importEnabled || !feed.importUrl) {
    throw new AppError(400, 'VALIDATION', { reason: 'feed_not_ready' });
  }
  await pullPartnerFeed(deps, partnerId, feed.importUrl, now);
  return getAdminFeed(deps, partnerId, now);
}

/** `PUT /api/admin/partner-games/:id/hidden`: приховати чи повернути чужу гру. */
export async function setPartnerGameHidden(
  deps: Pick<AppDeps, 'db'>,
  id: number,
  hidden: boolean,
): Promise<void> {
  const [g] = await deps.db
    .select({ id: externalGames.id })
    .from(externalGames)
    .where(eq(externalGames.id, id));
  if (!g) throw new AppError(404, 'NOT_FOUND');
  await deps.db.update(externalGames).set({ hidden }).where(eq(externalGames.id, id));
}
