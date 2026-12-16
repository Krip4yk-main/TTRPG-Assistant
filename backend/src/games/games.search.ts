import {
  and,
  asc,
  desc,
  eq,
  exists,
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
  type SQL,
} from 'drizzle-orm';
import { clubSearchCondition, liveClubIds } from '../partners/clubs.service.js';
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { z } from 'zod';
import {
  AGE_RATINGS,
  availabilityFit,
  expandOccurrences,
  FIT_HORIZON_DAYS,
  isRestrictedGame,
  meetsAgeRating,
  RATING_MIN_UNITS,
  SEARCH_SORTS,
  searchFiltersSchema,
  SESSION_WINDOW_DAYS,
  type AgeRating,
  type AvailabilityDto,
  type SavedFilters,
  type SearchFilters,
  type SearchGameCardDto,
  type SearchResultDto,
  type SearchSort,
} from '@nri/shared';
import type { AppDeps } from '../app.js';
import type { SessionUser } from '../auth/session.service.js';
import { getAvailability } from '../availability/availability.service.js';
import { gameBusyIntervals, type GameBusy } from '../calendar/game-busy.service.js';
import {
  gameApplications,
  gameBans,
  gameContentWarnings,
  gameMembers,
  gameSafetyTopics,
  userProfiles,
  games,
  gmBlacklist,
  publishedRatings,
  users,
} from '../db/schema/index.js';
import { AppError } from '../http/errors.js';
import { importedBusyForUsers } from '../scheduling/ical/calendar-import.service.js';
import { loadGames, toCardDto, viewerById, type Loaded } from './games.service.js';
import { toCardView, viewerAge, type Viewer } from './games.visibility.js';

const DAY_MS = 86_400_000;
/** Кандидатів за один SQL-запит, коли діє фільтр у пам'яті (календар/дати). */
export const BATCH = 200;
/** Скільки кандидатів максимум переглядає один запит; далі — сторінка з курсором. */
export const MAX_SCAN = 1000;
/** Верхня межа розгортання розкладу, коли задано лише `dateFrom`. */
const DATE_ONLY_FROM_SPAN_MS = 366 * DAY_MS;

// ---------- курсор ----------

/**
 * Курсор — непрозорий токен: AES-256-GCM над JSON `{ s, r, k, id }` (сортування, ранг
 * статусу (0 — набір, 1 — гра вже йде), ключ сортування останнього виданого рядка (ISO; для
 * `gm_rating` — опублікований рейтинг майстра як у БД або `null`) та його id),
 * base64url(`iv | tag | шифротекст`). `t` — момент першої сторінки `soonest`: найближчі сесії
 * всіх сторінок рахуються від нього, тож сесія, що почалась між сторінками, порядку не зсуває.
 * Шифрування не дає вичитати `starts_at`/`published_at` прихованої (16+/18+/21+) гри.
 * Ключ — HKDF-SHA256 від `IDENTITY_PEPPER` з окремою міткою. Підроблений, сміттєвий
 * курсор чи курсор іншого сортування → 400.
 */
const cursorSchema = z
  .object({
    s: z.enum(SEARCH_SORTS),
    r: z.union([z.literal(0), z.literal(1)]),
    k: z.union([z.iso.datetime(), z.number().min(0).max(9.99), z.null()]),
    id: z.number().int().positive(),
    t: z.iso.datetime().optional(),
  })
  .strict()
  .refine((c) => (c.s === 'gm_rating' ? typeof c.k !== 'string' : typeof c.k === 'string'));
type Cursor = z.output<typeof cursorSchema>;

const IV_BYTES = 12;
const TAG_BYTES = 16;
const cursorKeys = new WeakMap<AppDeps['env'], Buffer>();

function cursorKey(deps: AppDeps): Buffer {
  let key = cursorKeys.get(deps.env);
  if (!key) {
    key = Buffer.from(
      hkdfSync('sha256', deps.env.IDENTITY_PEPPER, Buffer.alloc(0), 'nri:search-cursor', 32),
    );
    cursorKeys.set(deps.env, key);
  }
  return key;
}

type SortKey = Date | number | null;

function sortKey(l: Loaded, sort: SearchSort): SortKey {
  if (sort === 'gm_rating') return l.gmOverall;
  // Видимі ігри (recruiting/started) завжди опубліковані — `published_at` не NULL.
  return sort === 'soonest' ? (l.sortAt ?? null) : l.row.publishedAt!;
}

/** Ранг статусу: ігри, що вже йдуть (`started`), — після всіх, що набирають гравців. */
function statusRank(row: Loaded['row']): 0 | 1 {
  return row.status === 'started' ? 1 : 0;
}

type After = { r: 0 | 1; k: SortKey; id: number };

function afterOf(l: Loaded, sort: SearchSort): After {
  return { r: statusRank(l.row), k: sortKey(l, sort), id: l.row.id };
}

function encodeCursor(deps: AppDeps, l: Loaded, sort: SearchSort, since: Date): string {
  const k = sortKey(l, sort);
  const c: Cursor = {
    s: sort,
    r: statusRank(l.row),
    k: k instanceof Date ? k.toISOString() : k,
    id: l.row.id,
    ...(sort === 'soonest' ? { t: since.toISOString() } : {}),
  };
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', cursorKey(deps), iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(c), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64url');
}

function decodeCursor(deps: AppDeps, raw: string, sort: SearchSort): Cursor {
  const invalid = () => new AppError(400, 'VALIDATION', { reason: 'INVALID_CURSOR' });
  let parsed: unknown;
  try {
    const buf = Buffer.from(raw, 'base64url');
    if (buf.length <= IV_BYTES + TAG_BYTES) throw invalid();
    const decipher = createDecipheriv('aes-256-gcm', cursorKey(deps), buf.subarray(0, IV_BYTES));
    decipher.setAuthTag(buf.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
    const plain = Buffer.concat([
      decipher.update(buf.subarray(IV_BYTES + TAG_BYTES)),
      decipher.final(),
    ]);
    parsed = JSON.parse(plain.toString('utf8'));
  } catch {
    throw invalid();
  }
  const c = cursorSchema.safeParse(parsed);
  if (!c.success || c.data.s !== sort) throw invalid();
  return c.data;
}

/**
 * Порядок і умова «після курсора». Першим ключем завжди йде ранг статусу: ігри, що вже
 * йдуть (`started`, видимі лише з `show_when_full`), стоять після всіх `recruiting`.
 * Далі `soonest` — за найближчою сесією, як на картці (`nextSessionSql`).
 * `newest` — за `published_at` спадно. `gm_rating` — за опублікованим рейтингом майстра
 * спадно, ігри майстрів без рейтингу — після (у межах рангу статусу). Нічиї — за id у тому ж
 * напрямку (для `soonest` — зростання, для інших — спадання).
 */
const rankSql = sql<number>`(case when ${games.status} = 'started' then 1 else 0 end)`;

/**
 * Опублікований рейтинг майстра з тим самим порогом, що й ключ курсора (`publishedOverall`):
 * зріз із менш ніж `RATING_MIN_UNITS` одиницями — як «без рейтингу».
 */
export const gmOverallSql = sql<
  number | null
>`(case when ${publishedRatings.units} >= ${RATING_MIN_UNITS} then ${publishedRatings.overall} end)`;

/**
 * Найближча сесія гри від `since`: запланована (перенесення й скасування враховано) або перша,
 * якщо гра ще не починалась. Немає ні тієї, ні тієї — наступна ще не створена, тобто вона за
 * вікном матеріалізації: таку гру ставимо на його кінець (точної дати правила в SQL немає).
 */
const nextSessionSql = (since: Date): SQL<string | Date | null> => sql`coalesce(
  (select min(s.starts_at) from game_sessions s where s.game_id = ${games.id} and s.status = 'scheduled' and s.starts_at >= ${since}),
  case when ${games.startsAt} >= ${since} then ${games.startsAt} end,
  cast(${new Date(since.getTime() + SESSION_WINDOW_DAYS * DAY_MS)} as datetime)
)`;

function ordering(sort: SearchSort, since: Date) {
  const withRank = (within: (c: After) => SQL | undefined) => (c: After) =>
    or(sql`${rankSql} > ${c.r}`, and(sql`${rankSql} = ${c.r}`, within(c)));
  const date = (k: SortKey) => k as Date;
  if (sort === 'soonest') {
    const key = nextSessionSql(since);
    const at = (c: After) => sql`cast(${date(c.k)} as datetime)`;
    return {
      sortAt: key,
      order: [asc(rankSql), asc(key), asc(games.id)],
      after: withRank((c) =>
        or(sql`${key} > ${at(c)}`, and(sql`${key} = ${at(c)}`, gt(games.id, c.id))),
      ),
    };
  }
  if (sort === 'gm_rating') {
    // `overall` — DECIMAL(3,2): ключ курсора порівнюємо як той самий тип, без похибки double.
    const k = (c: After) => sql`cast(${c.k} as decimal(3,2))`;
    return {
      order: [asc(rankSql), sql`${gmOverallSql} is null`, desc(gmOverallSql), desc(games.id)],
      after: withRank((c) =>
        c.k === null
          ? and(isNull(gmOverallSql), lt(games.id, c.id))
          : or(
              isNull(gmOverallSql),
              sql`${gmOverallSql} < ${k(c)}`,
              and(sql`${gmOverallSql} = ${k(c)}`, lt(games.id, c.id)),
            ),
      ),
    };
  }
  return {
    order: [asc(rankSql), desc(games.publishedAt), desc(games.id)],
    after: withRank((c) =>
      or(
        lt(games.publishedAt, date(c.k)),
        and(eq(games.publishedAt, date(c.k)), lt(games.id, c.id)),
      ),
    ),
  };
}

// ---------- фільтри ----------

/**
 * Гра ще «актуальна»: регулярна (кампанія з повтором) або разова, чия сесія ще попереду.
 * Разові ігри з `starts_at` у минулому не показуються в пошуку, sitemap і OG-прев'ю. Та сама межа
 * поза SQL — `isOpenByDate` у `@nri/shared` (прийом заявок, OG): міняти лише разом.
 */
export function openGamePredicate(now: Date): SQL {
  return or(ne(games.recurrence, 'none'), gt(games.startsAt, now))!;
}

/**
 * Гра в публічних списках (пошук, sitemap): актуальна, не «мертва» й не прихована майстром
 * (`unlisted`). Така гра лишається доступною за посиланням, учасникам і в профілі майстра.
 */
export function listedGamePredicate(now: Date): SQL {
  return and(openGamePredicate(now), isNull(games.deadAt), eq(games.unlisted, false))!;
}

/** Активні учасники (`left_at IS NULL`). */
const memberCount = sql`(select count(*) from ${gameMembers} where ${gameMembers.gameId} = ${games.id} and ${gameMembers.leftAt} is null)`;

/** Майстер, якого можна вибрати у фільтрі (рядок `users` — майстер гри, див. `loadGames`). */
export const selectableGm = and(eq(users.status, 'active'), eq(users.isBanned, false))!;

/**
 * SQL-префільтр за всіма полями, крім календаря (і точної перевірки дат). Запит має приєднати
 * `users` майстра (умова `gmPublicIds`).
 */
function sqlFilters(deps: AppDeps, f: SearchFilters, now: Date): SQL[] {
  const c: (SQL | undefined)[] = [
    // Видимі: набір гравців (повна гра — лише з show_when_full); гра, що йде, — лише з
    // show_when_full. Разова гра з початком у минулому й «мертва» гра — не видимі.
    listedGamePredicate(now),
    or(
      and(
        eq(games.status, 'recruiting'),
        or(eq(games.showWhenFull, true), sql`${games.maxPlayers} > ${memberCount}`),
      ),
      and(eq(games.status, 'started'), eq(games.showWhenFull, true)),
    ),
    isNotNull(games.publishedAt),
  ];
  // Системи: вибрані з каталогу та/або «інша» (власна назва без системи каталогу).
  const otherSystem = and(isNull(games.systemId), isNotNull(games.systemOther));
  if (f.systemIds?.length || f.otherSystem === 'only') {
    c.push(
      or(
        f.systemIds?.length ? inArray(games.systemId, f.systemIds) : undefined,
        f.otherSystem === 'only' ? otherSystem : undefined,
      ),
    );
  }
  if (f.excludeSystemIds?.length) {
    c.push(or(isNull(games.systemId), notInArray(games.systemId, f.excludeSystemIds)));
  }
  if (f.otherSystem === 'exclude') c.push(isNotNull(games.systemId));
  if (f.genreIds?.length) c.push(inArray(games.genreId, f.genreIds));
  if (f.excludeGenreIds?.length) c.push(notInArray(games.genreId, f.excludeGenreIds));
  if (f.format) c.push(eq(games.format, f.format));
  if (f.kind) c.push(eq(games.kind, f.kind));
  if (f.language) c.push(eq(games.language, f.language));
  // План 68: тривалість — лише модулі й кампанії з указаною; стиль — хоча б один зі збігом.
  if (f.sessionsEstimates?.length) c.push(inArray(games.sessionsEstimate, f.sessionsEstimates));
  if (f.playStyles?.length) {
    c.push(sql`json_overlaps(${games.playStyles}, ${JSON.stringify(f.playStyles)})`);
  }
  // Місто — без урахування регістру й виду апострофа (' ʼ ’): «Кам'янець» = «Кам’янець».
  if (f.city) {
    const city = f.city.toLowerCase().replace(/['ʼ’]/g, '’');
    c.push(sql`replace(replace(lower(${games.city}), '''', '’'), 'ʼ', '’') = ${city}`);
  }
  if (f.platform) {
    c.push(
      f.excludePlatform
        ? or(isNull(games.platform), sql`lower(${games.platform}) <> lower(${f.platform})`)
        : sql`lower(${games.platform}) = lower(${f.platform})`,
    );
  }
  if (f.ageRatings?.length) c.push(inArray(games.ageRating, f.ageRatings));
  // Рівень X → ігри з X або `any`; `any` у фільтрі — без обмеження.
  if (f.experience && f.experience !== 'any') {
    c.push(inArray(games.experience, [f.experience, 'any']));
  }
  if (f.priceMode === 'free') {
    c.push(isNull(games.priceUah));
  } else if (f.priceMode === 'paid') {
    c.push(isNotNull(games.priceUah));
    if (f.priceMax !== undefined) c.push(lte(games.priceUah, f.priceMax));
  } else if (f.priceMax !== undefined) {
    c.push(or(isNull(games.priceUah), lte(games.priceUah, f.priceMax)));
  }
  if (f.hasFreeSlots) c.push(sql`${games.maxPlayers} > ${memberCount}`);
  if (f.excludeWarningIds?.length) {
    c.push(
      notExists(
        deps.db
          .select({ one: sql`1` })
          .from(gameContentWarnings)
          .where(
            and(
              eq(gameContentWarnings.gameId, games.id),
              inArray(gameContentWarnings.warningId, f.excludeWarningIds),
            ),
          ),
      ),
    );
  }
  // «Є інструменти безпеки»: інструмент, власна межа/завіса чи тема каталогу як межа/завіса.
  if (f.hasSafetyTools) {
    c.push(
      or(
        sql`json_length(${games.safetyTools}) > 0`,
        sql`json_length(${games.linesCustom}) > 0`,
        sql`json_length(${games.veilsCustom}) > 0`,
        exists(
          deps.db
            .select({ one: sql`1` })
            .from(gameSafetyTopics)
            .where(eq(gameSafetyTopics.gameId, games.id)),
        ),
      ),
    );
  }
  // «Для новачків»: гра для новачків або майстер «Радий новачкам» на грі для будь-кого.
  if (f.newcomers) {
    c.push(
      or(
        eq(games.experience, 'beginner'),
        and(
          eq(games.experience, 'any'),
          exists(
            deps.db
              .select({ one: sql`1` })
              .from(userProfiles)
              .where(
                and(
                  eq(userProfiles.userId, games.gmUserId),
                  eq(userProfiles.welcomesNewcomers, true),
                ),
              ),
          ),
        ),
      ),
    );
  }
  if (f.gmPublicIds?.length) {
    c.push(inArray(users.publicId, f.gmPublicIds), selectableGm);
  }
  if (f.excludeGmPublicIds?.length) c.push(notInArray(users.publicId, f.excludeGmPublicIds));
  // Грубий префільтр дат; точна перевірка (є сесія у вікні) — у пам'яті.
  if (f.dateTo) c.push(lt(games.startsAt, new Date(f.dateTo)));
  if (f.dateFrom) {
    c.push(or(ne(games.recurrence, 'none'), gte(games.startsAt, new Date(f.dateFrom))));
  }
  return c.filter((x): x is SQL => x !== undefined);
}

/** Поля гри, яких досить фільтру в пам'яті. */
export type SlotRow = Pick<
  Loaded['row'],
  'id' | 'startsAt' | 'durationMinutes' | 'recurrence' | 'weekdays' | 'timezone'
>;

/** Слоти правила гри в `[from, to)`; гра без дати старту (чернетка) — без слотів. */
const occurrences = (row: SlotRow, from: Date, to: Date, limit?: number) =>
  row.startsAt === null
    ? []
    : expandOccurrences(
        {
          startsAt: row.startsAt.toISOString(),
          durationMinutes: row.durationMinutes,
          recurrence: row.recurrence,
          weekdays: row.weekdays,
          timezone: row.timezone,
        },
        from,
        to,
        limit,
      );

type Check = (row: SlotRow) => { pass: boolean; fit?: 'full' | 'partial'; unmarked?: boolean };

/** Фільтр у пам'яті (дати й календар) або `null`, якщо не потрібен. */
function memoryFilter(
  f: SearchFilters,
  availability: AvailabilityDto | null,
  { busy, imported }: ViewerBusy,
  now: Date,
): Check | null {
  const checks: Check[] = [];
  if (f.dateFrom || f.dateTo) {
    const from = new Date(Math.max(now.getTime(), f.dateFrom ? Date.parse(f.dateFrom) : 0));
    const to = f.dateTo ? new Date(f.dateTo) : new Date(from.getTime() + DATE_ONLY_FROM_SPAN_MS);
    checks.push((row) => ({ pass: occurrences(row, from, to, 1).length > 0 }));
  }
  if (availability) {
    const horizon = new Date(now.getTime() + FIT_HORIZON_DAYS * DAY_MS);
    // Без вибору: лише коли вільного не позначено, але є інші дані календаря.
    const includeUnmarked =
      f.calendar.includeUnmarked ??
      (availability.slots.length === 0 && (Boolean(availability.busySlots?.length) || imported));
    checks.push((row) => {
      // Зайнятість від власних ігор глядача; сесії самої гри-кандидата її не займають.
      const own = busy.filter((b) => b.gameId !== row.id);
      const { fit, unmarked } = availabilityFit(occurrences(row, now, horizon), availability, own, {
        includeUnmarked,
      });
      if (fit === 'full' || (fit === 'partial' && f.calendar.includePartial)) {
        return { pass: true, fit, unmarked };
      }
      return { pass: false };
    });
  }
  if (checks.length === 0) return null;
  return (row) => {
    let fit: 'full' | 'partial' | undefined;
    let unmarked = false;
    for (const check of checks) {
      const r = check(row);
      if (!r.pass) return { pass: false };
      fit = r.fit ?? fit;
      unmarked ||= r.unmarked ?? false;
    }
    return { pass: true, fit, unmarked };
  };
}

async function calendarAvailability(
  deps: AppDeps,
  f: SearchFilters,
  userId: number | undefined,
): Promise<AvailabilityDto | null> {
  switch (f.calendar.mode) {
    case 'off':
      return null;
    case 'custom':
      return f.calendar.availability!;
    case 'mine':
      if (userId === undefined) throw new AppError(401, 'UNAUTHENTICATED');
      return getAvailability(deps, userId);
  }
}

interface ViewerBusy {
  busy: GameBusy[];
  /** Підключено календар, і він оновлюється. */
  imported: boolean;
}

/**
 * Зайнятість глядача для фільтра календаря: сесії його ігор (`gameBusyIntervals`) та
 * імпортовані з iCal інтервали (`gameId: 0` — жодна гра-кандидат їх не «звільняє»).
 */
async function viewerBusy(
  deps: AppDeps,
  userId: number,
  from: Date,
  to: Date,
): Promise<ViewerBusy> {
  const [own, imported] = await Promise.all([
    gameBusyIntervals(deps, userId, from, to, from),
    importedBusyForUsers(deps.db, [userId], from, to),
  ]);
  const ical = (imported.get(userId) ?? []).map((b) => ({
    gameId: 0,
    gameTitle: '',
    sessionId: null,
    start: b.start,
    end: b.end,
  }));
  return { busy: [...own, ...ical], imported: imported.has(userId) };
}

const RESTRICTED_RATINGS: AgeRating[] = AGE_RATINGS.filter((r) => r !== 'none');

/** Чи задано хоч один фільтр за атрибутами гри (усе, крім `ageRatings`/`sort`/`cursor`/`limit`). */
function hasDetailFilters(f: SearchFilters): boolean {
  return Boolean(
    f.systemIds?.length ||
    f.excludeSystemIds?.length ||
    f.otherSystem ||
    f.genreIds?.length ||
    f.excludeGenreIds?.length ||
    f.format ||
    f.city ||
    f.kind ||
    f.dateFrom ||
    f.dateTo ||
    f.priceMode !== 'any' ||
    f.priceMax !== undefined ||
    (f.experience && f.experience !== 'any') ||
    f.platform ||
    f.language ||
    f.sessionsEstimates?.length ||
    f.playStyles?.length ||
    f.hasFreeSlots ||
    f.excludeWarningIds?.length ||
    f.hasSafetyTools ||
    f.newcomers ||
    f.gmPublicIds?.length ||
    f.clubId !== undefined ||
    f.excludeGmPublicIds?.length ||
    f.calendar.mode !== 'off',
  );
}

/**
 * Ігри з віковою позначкою, якої глядач не проходить (крім власних ігор майстра), з
 * детальними фільтрами не видаються взагалі: інакше перемиканням фільтрів можна було б
 * вивідати місто, ціну, розклад тощо. Без детальних фільтрів вони лишаються у видачі
 * як `RestrictedGameDto`.
 */
export function hideRestricted(viewer: Viewer, now: Date): SQL | undefined {
  const age = viewerAge(viewer, now);
  const failed = RESTRICTED_RATINGS.filter((r) => !meetsAgeRating(age, r));
  if (failed.length === 0) return undefined;
  const notFailed = notInArray(games.ageRating, failed);
  return viewer ? or(notFailed, eq(games.gmUserId, viewer.userId)) : notFailed;
}

/** Без ігор майстрів, яких глядач заблокував (зокрема тих, де він сам учасник). */
export function notBlockedGm(
  deps: AppDeps,
  userId: number,
  gm: typeof games.gmUserId | typeof users.id = games.gmUserId,
): SQL {
  return notExists(
    deps.db
      .select({ one: sql`1` })
      .from(gmBlacklist)
      .where(and(eq(gmBlacklist.gmUserId, userId), eq(gmBlacklist.userId, gm))),
  );
}

// ---------- пошук ----------

/**
 * Пошук ігор. Сторінка збирається так: SQL-префільтр по ключу сортування після курсора
 * (до 200 кандидатів за запит, коли є фільтр у пам'яті), потім фільтр у пам'яті; збираємо
 * `limit + 1` придатних, щоб знати, чи є наступна сторінка. Курсор — ключ останнього
 * ВИДАНОГО рядка, тож відкинуті після нього рядки на наступній сторінці переглядаються
 * знову (і знову відкидаються) — без пропусків і дублів. Якщо переглянуто `MAX_SCAN`
 * кандидатів, сторінка може бути коротшою за `limit` (навіть порожньою) з курсором на
 * останньому переглянутому рядку.
 */
export async function searchGames(
  deps: AppDeps,
  user: SessionUser | undefined,
  body: unknown,
): Promise<SearchResultDto> {
  const f = searchFiltersSchema.parse(body);
  let after: After | null = null;
  // Цілі секунди: `datetime` у БД без мілісекунд.
  let since = new Date(Math.floor(Date.now() / 1000) * 1000);
  if (f.cursor !== undefined) {
    const c = decodeCursor(deps, f.cursor, f.sort);
    after = { r: c.r, k: typeof c.k === 'string' ? new Date(c.k) : c.k, id: c.id };
    if (c.t) since = new Date(c.t);
  }
  const { picked, next, viewer, now } = await runSearch(deps, user?.userId, f, after, since);
  const items = picked.map(({ l, fit, unmarked }) => {
    const card = toCardView(toCardDto(l, now), l.row.gmUserId, viewer, now);
    if (isRestrictedGame(card) || fit === undefined) return card;
    return {
      ...card,
      fit,
      ...(unmarked ? { fitUnmarked: true as const } : {}),
    } satisfies SearchGameCardDto;
  });
  return { items, nextCursor: next ? encodeCursor(deps, next, f.sort, since) : null };
}

/**
 * Нові ігри за фільтром для зведення (План 33): ті самі умови, що в `searchGames` цього глядача,
 * опубліковані в `(after, until]`; без недоступних за віком, власних і тих, де глядач учасник чи
 * заявник (зокрема колишній) або забанений. Новіші першими.
 */
export async function searchNewGames(
  deps: AppDeps,
  userId: number,
  filters: SavedFilters,
  window: { after: Date; until: Date },
  limit: number,
): Promise<{ id: number; title: string; publishedAt: Date }[]> {
  const f: SearchFilters = { ...filters, sort: 'newest', limit };
  const own = (t: typeof gameMembers | typeof gameApplications | typeof gameBans) =>
    notExists(
      deps.db
        .select({ one: sql`1` })
        .from(t)
        .where(and(eq(t.gameId, games.id), eq(t.userId, userId))),
    );
  const { picked } = await runSearch(deps, userId, f, null, new Date(), [
    gt(games.publishedAt, window.after),
    lte(games.publishedAt, window.until),
    ne(games.gmUserId, userId),
    own(gameMembers),
    own(gameApplications),
    own(gameBans),
  ]);
  return picked.map(({ l }) => ({
    id: l.row.id,
    title: l.row.title,
    publishedAt: l.row.publishedAt!,
  }));
}

interface SearchRun {
  picked: { l: Loaded; fit?: 'full' | 'partial'; unmarked?: boolean }[];
  /** Рядок, від якого йде наступна сторінка; `null` — кінець. */
  next: Loaded | null;
  viewer: Viewer;
  now: Date;
}

/**
 * Умови пошуку для цього глядача — спільні для списку ігор, зведення й списку майстрів.
 * `strict` — без ігор, недоступних за віком, навіть якщо детальних фільтрів немає.
 */
export async function searchConditions(
  deps: AppDeps,
  userId: number | undefined,
  f: SearchFilters,
  strict: boolean,
): Promise<{ base: SQL[]; filter: Check | null; viewer: Viewer; now: Date }> {
  const now = new Date();
  const [availability, viewer, busy] = await Promise.all([
    calendarAvailability(deps, f, userId),
    userId === undefined ? null : viewerById(deps, userId),
    // Залогінений з увімкненим календарем (`mine`/`custom`): сесії його ігор і імпортовані
    // з iCal події — зайнятий час.
    f.calendar.mode !== 'off' && userId !== undefined
      ? viewerBusy(deps, userId, now, new Date(now.getTime() + FIT_HORIZON_DAYS * DAY_MS))
      : Promise.resolve<ViewerBusy>({ busy: [], imported: false }),
  ]);
  const base = sqlFilters(deps, f, now);
  // Ігри клубу (План 84): видимість позначки залежить від того, чи жива співпраця клубу.
  if (f.clubId !== undefined) {
    const live = (await liveClubIds(deps.db, now, [f.clubId])).has(f.clubId);
    base.push(clubSearchCondition(f.clubId, live)!);
  }
  if (strict || hasDetailFilters(f)) {
    const hide = hideRestricted(viewer, now);
    if (hide) base.push(hide);
  }
  if (userId !== undefined) base.push(notBlockedGm(deps, userId));
  return { base, filter: memoryFilter(f, availability, busy, now), viewer, now };
}

/** Спільне ядро пошуку. `extra` — додаткові умови зведення (тоді без недоступних за віком ігор). */
async function runSearch(
  deps: AppDeps,
  userId: number | undefined,
  f: SearchFilters,
  after: After | null,
  since: Date,
  extra: SQL[] = [],
): Promise<SearchRun> {
  const conditions = await searchConditions(deps, userId, f, extra.length > 0);
  const { filter, viewer, now } = conditions;
  const { order, after: afterCond, sortAt } = ordering(f.sort, since);
  const base = [...conditions.base, ...extra];
  const batch = filter ? BATCH : f.limit + 1;

  const picked: SearchRun['picked'] = [];
  let scanned = 0;
  let last: Loaded | null = null;
  let exhausted = false;
  while (picked.length <= f.limit && scanned < MAX_SCAN) {
    const where = and(...base, ...(after ? [afterCond(after)] : []));
    const rows = await loadGames(deps, where, order, batch, sortAt);
    for (const l of rows) {
      scanned++;
      last = l;
      const r: ReturnType<Check> = filter ? filter(l.row) : { pass: true };
      if (r.pass) picked.push({ l, fit: r.fit, unmarked: r.unmarked });
      if (picked.length > f.limit) break;
    }
    if (rows.length < batch) {
      exhausted = true;
      break;
    }
    after = afterOf(last!, f.sort);
  }

  let next: Loaded | null = null;
  if (picked.length > f.limit) {
    picked.length = f.limit;
    next = picked.at(-1)!.l;
  } else if (!exhausted) next = last;
  return { picked, next, viewer, now };
}
