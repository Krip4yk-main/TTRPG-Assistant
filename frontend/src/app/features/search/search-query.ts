import type { ParamMap, Params } from '@angular/router';
import {
  AGE_RATINGS,
  GAME_EXPERIENCE,
  GAME_FORMATS,
  GAME_KINDS,
  GAME_LANGUAGES,
  MAX_DATE_WINDOW_DAYS,
  PLAY_STYLES,
  PRICE_MODES,
  SEARCH_GMS_MAX,
  SEARCH_OTHER_SYSTEM,
  SEARCH_SORTS,
  SESSIONS_ESTIMATES,
  toZoned,
  zonedToUtc,
  type AgeRating,
  type AvailabilityDto,
  type GameExperience,
  type GameFormat,
  type GameKind,
  type GameLanguage,
  type PlayStyle,
  type SearchFiltersInput,
  type SearchOtherSystem,
  type SearchSort,
  type SessionsEstimate,
} from '@nri/shared';

export type PriceMode = (typeof PRICE_MODES)[number];
/** Режим календаря, який можна задати в URL (`custom` — лише в пам'яті сторінки). */
export type UrlCalendarMode = 'off' | 'mine';

/** Стан фільтрів пошуку, як він живе в URL. Дати — `YYYY-MM-DD` у поясі користувача. */
export interface SearchFilterState {
  systemIds: number[];
  /** «Крім цих» (три стани в списку, План 59). */
  excludeSystemIds: number[];
  /** «Інша система» (не з каталогу): лише / крім. */
  otherSystem?: SearchOtherSystem;
  genreIds: number[];
  excludeGenreIds: number[];
  format?: GameFormat;
  city?: string;
  kind?: GameKind;
  dateFrom?: string;
  dateTo?: string;
  priceMode: PriceMode;
  priceMax?: number;
  ageRatings: AgeRating[];
  experience?: GameExperience;
  platform?: string;
  /** `platform` — «крім цієї». */
  excludePlatform: boolean;
  language?: GameLanguage;
  /** Лише модулі й кампанії з цими орієнтовними тривалостями (План 68). */
  sessionsEstimates: SessionsEstimate[];
  /** Ігри хоча б з одним із цих стилів (План 68). */
  playStyles: PlayStyle[];
  hasFreeSlots: boolean;
  /** Лише ігри, де майстер зазначив інструменти безпеки, межі чи завіси. */
  hasSafetyTools: boolean;
  /** «Для новачків» (План 69). */
  newcomers: boolean;
  excludeWarningIds: number[];
  /** Лише ігри цього клубу (План 84). */
  clubId?: number;
  /** Лише ігри цих майстрів (`publicId`). */
  gmPublicIds: string[];
  /** Без ігор цих майстрів. */
  excludeGmPublicIds: string[];
  /** Не задано — типовий режим (`mine`, якщо в користувача є дані календаря). */
  calendar?: UrlCalendarMode;
  includePartial: boolean;
  /** Непозначений час теж підходить; не задано — за календарем (`defaultUnmarked`). */
  includeUnmarked?: boolean;
  sort: SearchSort;
}

export const EMPTY_FILTERS: SearchFilterState = {
  systemIds: [],
  excludeSystemIds: [],
  genreIds: [],
  excludeGenreIds: [],
  excludePlatform: false,
  excludeGmPublicIds: [],
  priceMode: 'any',
  ageRatings: [],
  sessionsEstimates: [],
  playStyles: [],
  hasFreeSlots: false,
  hasSafetyTools: false,
  newcomers: false,
  excludeWarningIds: [],
  gmPublicIds: [],
  includePartial: false,
  sort: 'soonest',
};

/** Імена query-параметрів. */
const P = {
  systems: 'systems',
  noSystems: 'noSystems',
  otherSystem: 'other',
  genres: 'genres',
  noGenres: 'noGenres',
  format: 'format',
  city: 'city',
  kind: 'kind',
  from: 'from',
  to: 'to',
  price: 'price',
  priceMax: 'priceMax',
  age: 'age',
  experience: 'exp',
  platform: 'platform',
  noPlatform: 'noPlatform',
  language: 'lang',
  length: 'length',
  styles: 'styles',
  free: 'free',
  safety: 'safety',
  newcomers: 'newcomers',
  noWarnings: 'noWarn',
  gms: 'gms',
  club: 'club',
  noGms: 'noGms',
  calendar: 'cal',
  partial: 'partial',
  unmarked: 'unmarked',
  sort: 'sort',
} as const;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function oneOf<T extends string>(values: readonly T[], v: string | null): T | undefined {
  return v !== null && (values as readonly string[]).includes(v) ? (v as T) : undefined;
}

/** Список значень зі списку дозволених (`a,b`), без повторів, у порядку `values`. */
function enumList<T extends string>(values: readonly T[], v: string | null): T[] {
  const got = new Set((v ?? '').split(','));
  return values.filter((x) => got.has(x));
}

function idList(v: string | null): number[] {
  if (!v) return [];
  const ids = v
    .split(',')
    .map(Number)
    .filter((n) => Number.isInteger(n) && n > 0);
  return [...new Set(ids)].slice(0, 50);
}

/**
 * `publicId` майстрів. Неіснуючий не відкидаємо (пошук нічого не знайде, а сторінка пояснить):
 * мовчки прибраний фільтр показав би ігри всіх.
 */
function gmList(v: string | null): string[] {
  const ids = (v ?? '').split(',').map((id) => id.trim().slice(0, 32));
  return [...new Set(ids.filter(Boolean))].slice(0, SEARCH_GMS_MAX);
}

function text(v: string | null, max: number): string | undefined {
  const t = v?.trim().slice(0, max);
  return t ? t : undefined;
}

/** `YYYY-MM-DD` справжньої дати (`2027-02-30` не «перекочується» в березень). */
function isoDate(v: string | null): string | undefined {
  if (!v || !ISO_DATE.test(v)) return undefined;
  const [y, m, d] = v.split('-').map(Number) as [number, number, number];
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d
    ? v
    : undefined;
}

/** URL → фільтри; некоректні значення мовчки відкидаються. */
export function parseSearchParams(params: ParamMap): SearchFilterState {
  const rawPriceMax = params.get(P.priceMax)?.trim();
  const priceMax = rawPriceMax ? Number(rawPriceMax) : NaN;
  const priceMode = oneOf(PRICE_MODES, params.get(P.price)) ?? 'any';
  const ageRatings = (params.get(P.age) ?? '')
    .split(',')
    .map((v) => oneOf(AGE_RATINGS, v))
    .filter((v): v is AgeRating => v !== undefined);
  return {
    systemIds: idList(params.get(P.systems)),
    excludeSystemIds: idList(params.get(P.noSystems)),
    otherSystem: oneOf(SEARCH_OTHER_SYSTEM, params.get(P.otherSystem)),
    genreIds: idList(params.get(P.genres)),
    excludeGenreIds: idList(params.get(P.noGenres)),
    format: oneOf(GAME_FORMATS, params.get(P.format)),
    city: text(params.get(P.city), 80),
    kind: oneOf(GAME_KINDS, params.get(P.kind)),
    dateFrom: isoDate(params.get(P.from)),
    dateTo: isoDate(params.get(P.to)),
    priceMode,
    // Межа ціни — лише з «Лише платні» (старі посилання з межею без режиму — без неї).
    priceMax:
      priceMode === 'paid' && Number.isInteger(priceMax) && priceMax >= 0 && priceMax <= 100_000
        ? priceMax
        : undefined,
    ageRatings: [...new Set(ageRatings)],
    experience: oneOf(GAME_EXPERIENCE, params.get(P.experience)),
    platform: text(params.get(P.platform), 60),
    excludePlatform: params.get(P.noPlatform) === '1',
    language: oneOf(GAME_LANGUAGES, params.get(P.language)),
    sessionsEstimates: enumList(SESSIONS_ESTIMATES, params.get(P.length)),
    playStyles: enumList(PLAY_STYLES, params.get(P.styles)),
    hasFreeSlots: params.get(P.free) === '1',
    hasSafetyTools: params.get(P.safety) === '1',
    newcomers: params.get(P.newcomers) === '1',
    excludeWarningIds: idList(params.get(P.noWarnings)),
    gmPublicIds: gmList(params.get(P.gms)),
    clubId: clubParam(params.get(P.club)),
    excludeGmPublicIds: gmList(params.get(P.noGms)),
    calendar: oneOf(['off', 'mine'] as const, params.get(P.calendar)),
    includePartial: params.get(P.partial) === '1',
    includeUnmarked: { '1': true, '0': false }[params.get(P.unmarked) ?? ''],
    sort: oneOf(SEARCH_SORTS, params.get(P.sort)) ?? 'soonest',
  };
}

/** `?club=` — додатне ціле; інакше фільтра немає. */
function clubParam(raw: string | null): number | undefined {
  const n = Number(raw);
  return raw && /^[1-9]\d{0,15}$/.test(raw) && Number.isSafeInteger(n) ? n : undefined;
}

/** Фільтри → query-параметри (типові значення не пишуться; `null` прибирає параметр). */
export function toSearchParams(f: SearchFilterState): Params {
  const list = (xs: readonly (number | string)[]) => (xs.length ? xs.join(',') : null);
  return {
    [P.systems]: list(f.systemIds),
    [P.noSystems]: list(f.excludeSystemIds),
    [P.otherSystem]: f.otherSystem ?? null,
    [P.genres]: list(f.genreIds),
    [P.noGenres]: list(f.excludeGenreIds),
    [P.format]: f.format ?? null,
    [P.city]: f.city ?? null,
    [P.kind]: f.kind ?? null,
    [P.from]: f.dateFrom ?? null,
    [P.to]: f.dateTo ?? null,
    [P.price]: f.priceMode === 'any' ? null : f.priceMode,
    [P.priceMax]: f.priceMode !== 'paid' || f.priceMax === undefined ? null : f.priceMax,
    [P.age]: list(f.ageRatings),
    [P.experience]: f.experience ?? null,
    [P.platform]: f.platform ?? null,
    [P.noPlatform]: f.platform && f.excludePlatform ? '1' : null,
    [P.language]: f.language ?? null,
    [P.length]: list(f.sessionsEstimates),
    [P.styles]: list(f.playStyles),
    [P.free]: f.hasFreeSlots ? '1' : null,
    [P.safety]: f.hasSafetyTools ? '1' : null,
    [P.newcomers]: f.newcomers ? '1' : null,
    [P.noWarnings]: list(f.excludeWarningIds),
    [P.gms]: list(f.gmPublicIds),
    [P.club]: f.clubId ?? null,
    [P.noGms]: list(f.excludeGmPublicIds),
    [P.calendar]: f.calendar ?? null,
    [P.partial]: f.includePartial ? '1' : null,
    [P.unmarked]: f.includeUnmarked === undefined ? null : f.includeUnmarked ? '1' : '0',
    [P.sort]: f.sort === 'soonest' ? null : f.sort,
  };
}

/** Чи задано хоч один фільтр (сортування й календар не рахуються). */
export function hasActiveFilters(f: SearchFilterState): boolean {
  const ignored = new Set<string>([P.sort, P.calendar, P.partial, P.unmarked]);
  return Object.entries(toSearchParams(f)).some(([k, v]) => v !== null && !ignored.has(k));
}

/** `YYYY-MM-DD` → північ цієї дати в поясі `tz` (ISO UTC). */
function midnight(date: string, tz: string, plusDays = 0): string {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  const shifted = new Date(Date.UTC(year, month - 1, day + plusDays));
  return zonedToUtc(
    {
      year: shifted.getUTCFullYear(),
      month: shifted.getUTCMonth() + 1,
      day: shifted.getUTCDate(),
      hour: 0,
      minute: 0,
    },
    tz,
  ).toISOString();
}

/**
 * Найдовший діапазон дат у фільтрі, діб (обидві межі включно). На добу менше за вікно
 * бекенду: перехід на літній/зимовий час може додати годину до інтервалу.
 */
export const MAX_RANGE_DAYS = MAX_DATE_WINDOW_DAYS - 1;

/** Помилка діапазону дат: кінець раніше початку або діапазон задовгий. */
export function dateRangeError(f: SearchFilterState): 'order' | 'window' | null {
  if (!f.dateFrom || !f.dateTo) return null;
  const days = Math.round((Date.parse(f.dateTo) - Date.parse(f.dateFrom)) / 86_400_000) + 1;
  if (days <= 0) return 'order';
  return days > MAX_RANGE_DAYS ? 'window' : null;
}

export type CalendarRequest =
  { mode: 'off' | 'mine' } | { mode: 'custom'; availability: AvailabilityDto };

export const SEARCH_PAGE_SIZE = 20;

/** Тіло `POST /api/games/search` без курсора. Некоректний діапазон дат не надсилається. */
export function toSearchRequest(
  f: SearchFilterState,
  calendar: CalendarRequest,
  timezone: string,
): SearchFiltersInput {
  const req: SearchFiltersInput = {
    priceMode: f.priceMode,
    sort: f.sort,
    limit: SEARCH_PAGE_SIZE,
    calendar: {
      ...calendar,
      includePartial: calendar.mode === 'off' ? false : f.includePartial,
      ...(calendar.mode === 'off' || f.includeUnmarked === undefined
        ? {}
        : { includeUnmarked: f.includeUnmarked }),
    },
  };
  if (f.systemIds.length) req.systemIds = f.systemIds;
  if (f.excludeSystemIds.length) req.excludeSystemIds = f.excludeSystemIds;
  if (f.otherSystem) req.otherSystem = f.otherSystem;
  if (f.genreIds.length) req.genreIds = f.genreIds;
  if (f.excludeGenreIds.length) req.excludeGenreIds = f.excludeGenreIds;
  if (f.format) req.format = f.format;
  if (f.city) req.city = f.city;
  if (f.kind) req.kind = f.kind;
  if (!dateRangeError(f)) {
    if (f.dateFrom) req.dateFrom = midnight(f.dateFrom, timezone);
    // Кінцева дата включно: до півночі наступного дня.
    if (f.dateTo) req.dateTo = midnight(f.dateTo, timezone, 1);
  }
  // Межа ціни — лише з «Лише платні» (поле «До, грн» є лише там).
  if (f.priceMax !== undefined && f.priceMode === 'paid') req.priceMax = f.priceMax;
  if (f.ageRatings.length) req.ageRatings = f.ageRatings;
  if (f.experience) req.experience = f.experience;
  if (f.platform) req.platform = f.platform;
  if (f.platform && f.excludePlatform) req.excludePlatform = true;
  if (f.language) req.language = f.language;
  if (f.sessionsEstimates.length) req.sessionsEstimates = f.sessionsEstimates;
  if (f.playStyles.length) req.playStyles = f.playStyles;
  if (f.hasFreeSlots) req.hasFreeSlots = true;
  if (f.hasSafetyTools) req.hasSafetyTools = true;
  if (f.newcomers) req.newcomers = true;
  if (f.excludeWarningIds.length) req.excludeWarningIds = f.excludeWarningIds;
  if (f.gmPublicIds.length) req.gmPublicIds = f.gmPublicIds;
  if (f.clubId !== undefined) req.clubId = f.clubId;
  if (f.excludeGmPublicIds.length) req.excludeGmPublicIds = f.excludeGmPublicIds;
  return req;
}

/** Календарна дата (`YYYY-MM-DD`) моменту в поясі `tz`. */
function dateIn(ms: number, tz: string): string {
  const { year, month, day } = toZoned(new Date(ms), tz);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${year}-${pad(month)}-${pad(day)}`;
}

/**
 * Тіло пошуку (збережений фільтр) → стан фільтрів і календар «для цього пошуку» (якого в URL
 * немає). Обернене до `toSearchRequest`: `dateTo` — перша мить після останньої доби.
 */
export function fromSearchRequest(
  req: SearchFiltersInput,
  timezone: string,
): { filters: SearchFilterState; customCalendar: AvailabilityDto | null } {
  const { calendar } = req;
  // Дні тижня перевірено схемою — у типі входу вони ще просто числа.
  const custom =
    calendar?.mode === 'custom'
      ? ((calendar.availability ?? null) as AvailabilityDto | null)
      : null;
  return {
    filters: {
      systemIds: req.systemIds ?? [],
      excludeSystemIds: req.excludeSystemIds ?? [],
      otherSystem: req.otherSystem,
      genreIds: req.genreIds ?? [],
      excludeGenreIds: req.excludeGenreIds ?? [],
      format: req.format,
      city: req.city,
      kind: req.kind,
      dateFrom: req.dateFrom && dateIn(Date.parse(req.dateFrom), timezone),
      dateTo: req.dateTo && dateIn(Date.parse(req.dateTo) - 1, timezone),
      priceMode: req.priceMode ?? 'any',
      priceMax: req.priceMax,
      ageRatings: req.ageRatings ?? [],
      experience: req.experience,
      platform: req.platform,
      excludePlatform: Boolean(req.platform && req.excludePlatform),
      language: req.language,
      sessionsEstimates: req.sessionsEstimates ?? [],
      playStyles: req.playStyles ?? [],
      hasFreeSlots: req.hasFreeSlots ?? false,
      hasSafetyTools: req.hasSafetyTools ?? false,
      newcomers: req.newcomers ?? false,
      excludeWarningIds: req.excludeWarningIds ?? [],
      gmPublicIds: req.gmPublicIds ?? [],
      ...(req.clubId !== undefined ? { clubId: req.clubId } : {}),
      excludeGmPublicIds: req.excludeGmPublicIds ?? [],
      calendar: calendar?.mode === 'mine' ? 'mine' : custom ? undefined : 'off',
      includePartial: calendar?.includePartial ?? false,
      includeUnmarked: calendar?.includeUnmarked,
      sort: req.sort ?? 'soonest',
    },
    customCalendar: custom,
  };
}

/** Чи є в календарі хоч щось: вільне, зайняте або підключений календар. */
export const hasCalendarData = (a: AvailabilityDto): boolean =>
  a.slots.length > 0 || Boolean(a.busySlots?.length) || Boolean(a.imported);

/** Без вибору людини непозначений час підходить, лише коли вільного не позначено (як на сервері). */
export const defaultUnmarked = (a: AvailabilityDto): boolean =>
  a.slots.length === 0 && hasCalendarData(a);

/** Режим календаря, що фактично застосовано до пошуку (`null` — ще визначається). */
export type EffectiveCalendarMode = 'off' | 'mine' | 'custom' | null;

/**
 * Який календар застосувати: гість — завжди `off` (навіть з `?cal=mine`); календар «для
 * цього пошуку» має пріоритет; далі `?cal=off`; інакше — `mine`, якщо є дані календаря.
 */
export function resolveCalendarMode(s: {
  signedIn: boolean;
  custom: boolean;
  chosen: UrlCalendarMode | undefined;
  hasCalendar: boolean | null;
}): EffectiveCalendarMode {
  if (!s.signedIn) return 'off';
  if (s.custom) return 'custom';
  if (s.chosen === 'off') return 'off';
  if (s.hasCalendar === null) return null;
  return s.hasCalendar ? 'mine' : 'off';
}
