import type { GameVenueDto } from './venues.js';
import { z } from 'zod';
import { THEME_IDS, type ThemeId } from './theme.js';
import type { AgeRating } from '../age.js';
import { availabilityInputSchema } from './availability.js';
import { toZoned, type Weekday } from '../schedule/tz.js';
import type { Recurrence } from '../schedule/occurrences.js';
import type { SeenState } from './views.js';
import type { StalenessState } from './dead-games.js';
import { emptySafetyList, safetyListSchema, safetyOverlap, safetyToolsSchema } from './safety.js';

export const GAME_FORMATS = ['online', 'offline'] as const;
export type GameFormat = (typeof GAME_FORMATS)[number];

/**
 * `module` — коротка кампанія на кілька сесій: поводиться точно як `campaign`, інша лише назва.
 * Тому в логіці перевіряйте `isSeriesKind(kind)` (кампанія або модуль), а не `kind === 'campaign'`.
 */
export const GAME_KINDS = ['oneshot', 'campaign', 'module'] as const;
export type GameKind = (typeof GAME_KINDS)[number];

/** Види ігор із кількома сесіями (розклад, пауза, донабір): кампанія й модуль. */
export const SERIES_KINDS = ['campaign', 'module'] as const satisfies readonly GameKind[];
export type SeriesKind = (typeof SERIES_KINDS)[number];

export function isSeriesKind(kind: GameKind | null | undefined): boolean {
  return kind === 'campaign' || kind === 'module';
}

export const RECURRENCES = [
  'none',
  'weekly',
  'biweekly',
  'monthly',
] as const satisfies readonly Recurrence[];

export const AGE_RATINGS = ['none', '16+', '18+', '21+'] as const satisfies readonly AgeRating[];

export const GAME_EXPERIENCE = ['any', 'beginner', 'experienced'] as const;
export type GameExperience = (typeof GAME_EXPERIENCE)[number];

export const GAME_LANGUAGES = ['uk', 'en'] as const;
export type GameLanguage = (typeof GAME_LANGUAGES)[number];

/**
 * Орієнтовна тривалість модуля чи кампанії (План 68): 3–5, 6–10, понад 10 сесій, без меж. Лише для
 * `isSeriesKind(kind)`; `null` — майстер не вказав (у ваншота — завжди `null`).
 */
export const SESSIONS_ESTIMATES = ['short', 'medium', 'long', 'open'] as const;
export type SessionsEstimate = (typeof SESSIONS_ESTIMATES)[number];

/**
 * Стиль гри (План 68) — до `PLAY_STYLES_MAX` позначок: рольова гра й діалоги, бої й тактика,
 * дослідження світу, загадки й розслідування, пісочниця (свобода вибору), легкий настрій і гумор.
 * Порядок — канонічний (так зберігаються й показуються).
 */
export const PLAY_STYLES = [
  'roleplay',
  'combat',
  'exploration',
  'mystery',
  'sandbox',
  'humor',
] as const;
export type PlayStyle = (typeof PLAY_STYLES)[number];
export const PLAY_STYLES_MAX = 3;

/** `paused` — кампанія чи модуль на паузі (лише `isSeriesKind(kind)`, ставить і знімає лише майстер). */
export const GAME_STATUSES = [
  'draft',
  'recruiting',
  'started',
  'paused',
  'finished',
  'cancelled',
] as const;
export type GameStatus = (typeof GAME_STATUSES)[number];

/**
 * Переходи статусу гри (`POST /api/games/:id/<action>`). `pause` (тіло `pauseInputSchema`):
 * `recruiting|started` → `paused`; `resume` (тіло `resumeInputSchema`): `paused` → `started`.
 * `finish` і `cancel` доступні й з `paused`.
 */
export const GAME_ACTIONS = ['publish', 'start', 'finish', 'cancel', 'pause', 'resume'] as const;
export type GameAction = (typeof GAME_ACTIONS)[number];

/** Причини паузи кампейну (`games.pause_reason`). */
export const PAUSE_REASONS = ['vacation', 'illness', 'study_work', 'other'] as const;
export type PauseReason = (typeof PAUSE_REASONS)[number];

/** Найдовший необов'язковий коментар до паузи. */
export const PAUSE_NOTE_MAX = 300;

const MINUTE_MS = 60_000;

/** Причина автоскасування майбутніх сесій під час паузи (`game_sessions.cancel_reason`). */
export const CAMPAIGN_PAUSED_REASON = 'campaign_paused';

/**
 * Приблизний час: майстер задає не точний початок, а вікно «з N до M» у день сесії. `startsAt`
 * — початок вікна (N), `startWindowMinutes` — його ширина (M − N, хв): 30..720 з кроком 30;
 * `null` — точний час. Кінець вікна рахується в UTC-мілісекундах (`windowEnd`), не в локальних
 * годинах, тож перехід на літній/зимовий час його не зсуває.
 */
export const START_WINDOW_MIN = 30;
export const START_WINDOW_MAX = 720;
export const START_WINDOW_STEP = 30;

/** Ширина вікна початку (`null` — точний час). */
export const startWindowMinutesSchema = z
  .number()
  .int()
  .min(START_WINDOW_MIN)
  .max(START_WINDOW_MAX)
  .multipleOf(START_WINDOW_STEP)
  .nullable();

/** Найпізніший початок сесії: `startsAt` + вікно (без вікна — сам `startsAt`). */
export function windowEnd(startsAt: Date, startWindowMinutes: number | null): Date {
  return new Date(startsAt.getTime() + (startWindowMinutes ?? 0) * MINUTE_MS);
}

/**
 * Гра ще «актуальна» за датою: регулярна або разова, чий початок строго попереду. Це та сама межа,
 * що в пошуку й sitemap (SQL-двійник — `openGamePredicate` у бекенді): вікно початку й тривалість
 * не враховуються.
 */
export function isOpenByDate(
  game: { recurrence: Recurrence; startsAt: Date | string | null },
  now: Date,
): boolean {
  if (game.recurrence !== 'none') return true;
  return game.startsAt !== null && new Date(game.startsAt).getTime() > now.getTime();
}

type OneshotTimes = {
  startsAt: Date | string | null;
  startWindowMinutes: number | null;
  durationMinutes: number;
};

/** Кінець ваншота: кінець вікна початку (без вікна — сам початок) плюс тривалість. */
export function oneshotEnd(game: OneshotTimes): Date | null {
  if (game.startsAt === null) return null;
  const lastStart = windowEnd(new Date(game.startsAt), game.startWindowMinutes);
  return new Date(lastStart.getTime() + game.durationMinutes * MINUTE_MS);
}

export type OneshotPhase = 'open' | 'started' | 'ended';

/**
 * Стан ваншота за часом: `open` — до початку (межа пошуку, `isOpenByDate`); `started` — почався:
 * заявок уже не подати (`GAME_ALREADY_STARTED`), але майстер ще може прийняти; `ended` — з
 * `oneshotEnd`: ні подати, ні прийняти (`GAME_ALREADY_HELD`). Перенесений у майбутнє знову `open`;
 * кампейн і гра без дати — завжди `open`.
 */
export function oneshotPhase(
  game: { kind: GameKind; recurrence: Recurrence } & OneshotTimes,
  now: Date,
): OneshotPhase {
  const end = oneshotEnd(game);
  if (game.kind !== 'oneshot' || end === null || isOpenByDate(game, now)) return 'open';
  return now.getTime() < end.getTime() ? 'started' : 'ended';
}

/** Поля, які в `recruiting`/`started` змінювати не можна (рішення власника). */
export const GAME_LOCKED_AFTER_PUBLISH = ['systemId', 'systemOther', 'kind'] as const;

/**
 * Умови гри, про зміну яких дізнаються учасники (`game.terms_changed`, План 33): `channels` —
 * посилання на канали, `warnings` — попередження про контент (каталог і власні), `limits` — межі
 * й завіси.
 */
export const GAME_TERM_FIELDS = [
  'price',
  'city',
  'address',
  'platform',
  'channels',
  'warnings',
  'ageRating',
  'limits',
  'safetyTools',
] as const;
export type GameTermField = (typeof GAME_TERM_FIELDS)[number];

export interface ChannelLink {
  label: string;
  url: string;
}

/** `''` → `null` для необов'язкових текстових полів. */
const optText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .transform((s) => (s === '' ? null : s));

const httpsUrl = z.url({ protocol: /^https$/ }).max(512);

const startsAt = z.iso
  .datetime({ offset: true })
  .refine((s) => new Date(s).getTime() % MINUTE_MS === 0, 'startsAt must be a whole minute')
  .transform((s) => new Date(s).toISOString());

const uniqueSorted = <T extends number>(xs: T[]): T[] => [...new Set(xs)].sort((a, b) => a - b);

const shape = {
  title: z.string().trim().min(1).max(120),
  description: z.string().trim().max(5000),
  systemId: z.number().int().positive().nullable(),
  systemOther: optText(80),
  genreId: z.number().int().positive(),
  format: z.enum(GAME_FORMATS),
  city: optText(80),
  address: optText(255),
  platform: optText(60),
  kind: z.enum(GAME_KINDS),
  /** `null` — дату ще не визначено (лише чернетка; публікація без дати — 422 `GAME_START_REQUIRED`). */
  startsAt: startsAt.nullable(),
  durationMinutes: z.number().int().min(30).max(720).multipleOf(30),
  /** Вікно початку сесій правила (див. `START_WINDOW_MIN`); `null` — точний час. */
  startWindowMinutes: startWindowMinutesSchema,
  recurrence: z.enum(RECURRENCES),
  weekdays: z
    .array(z.number().int().min(0).max(6))
    .max(7)
    .transform((w) => uniqueSorted(w as Weekday[])),
  minPlayers: z.number().int().min(1).max(20),
  maxPlayers: z.number().int().min(1).max(20),
  /** `null` (або 0) — безкоштовно; грн за сесію. */
  priceUah: z
    .number()
    .int()
    .min(0)
    .max(100_000)
    .nullable()
    .transform((p) => (p === 0 ? null : p)),
  ageRating: z.enum(AGE_RATINGS),
  experience: z.enum(GAME_EXPERIENCE),
  language: z.enum(GAME_LANGUAGES),
  /** Орієнтовна кількість сесій (лише модуль і кампанія); `null` — не вказано. */
  sessionsEstimate: z.enum(SESSIONS_ESTIMATES).nullable(),
  /** Стиль гри: до `PLAY_STYLES_MAX` позначок, без повторів, у порядку `PLAY_STYLES`. */
  playStyles: z
    .array(z.enum(PLAY_STYLES))
    .max(PLAY_STYLES.length * 2)
    .transform((xs) => PLAY_STYLES.filter((s) => xs.includes(s)))
    .refine((xs) => xs.length <= PLAY_STYLES_MAX, `At most ${PLAY_STYLES_MAX} play styles`),
  requirements: optText(2000),
  coverUrl: httpsUrl.nullable(),
  channelLinks: z
    .array(z.object({ label: z.string().trim().min(1).max(40), url: httpsUrl }).strict())
    .max(5),
  applicationQuestions: z.array(z.string().trim().min(1).max(300)).max(10),
  customWarnings: z.array(z.string().trim().min(1).max(60)).max(10),
  contentWarningIds: z
    .array(z.number().int().positive())
    .max(30)
    .transform((ids) => uniqueSorted(ids)),
  showWhenFull: z.boolean(),
  /** Інструменти безпеки (див. `SAFETY_TOOLS`); публічні, як і решта опису гри. */
  safetyTools: safetyToolsSchema,
  /** Межі (lines): теми, яких у грі не буде. Тема не може бути водночас межею й завісою. */
  lines: safetyListSchema,
  /** Завіси (veils): теми лише «за кадром». */
  veils: safetyListSchema,
  /** Згода майстра показати гру в публічному Telegram-каналі (План 34). */
  showInChannel: z.boolean(),
  /**
   * Приховати із загального пошуку: гри немає в списках, каналі й пошукових системах; є за прямим
   * посиланням, у профілі майстра й учасникам. Не секрет: посилання відкриває будь-хто.
   */
  unlisted: z.boolean(),
  /** Дизайн сторінки гри, який задав майстер; `null` — як у глядача. */
  uiTheme: z.enum(THEME_IDS).nullable(),
  /**
   * Гра сама починається й завершується за розкладом (План 80). Без поля: нова гра — за
   * налаштуванням майстра, наявна — без змін.
   */
  autoProgress: z.boolean().optional(),
  /**
   * Згода майстра показувати гру на сайтах-партнерах (План 93): відкриту гру в наборі віддаємо в
   * стрічку обміну. Без поля: нова гра — ні, наявна — без змін.
   */
  showOnPartners: z.boolean().optional(),
};

const gameObject = z.object(shape).strict();

/** Значення необов'язкових полів при створенні. */
const GAME_DEFAULTS = {
  description: '',
  systemId: null,
  systemOther: null,
  city: null,
  address: null,
  platform: null,
  recurrence: 'none',
  weekdays: [],
  priceUah: null,
  ageRating: 'none',
  experience: 'any',
  language: 'uk',
  sessionsEstimate: null,
  playStyles: [],
  requirements: null,
  coverUrl: null,
  channelLinks: [],
  applicationQuestions: [],
  customWarnings: [],
  contentWarningIds: [],
  showWhenFull: false,
  startWindowMinutes: null,
  safetyTools: [],
  lines: emptySafetyList(),
  veils: emptySafetyList(),
  showInChannel: false,
  unlisted: false,
  uiTheme: null,
} as const satisfies Partial<z.output<typeof gameObject>>;

/**
 * Нормалізовані поля гри (вихід `gameInputSchema`). `showInChannel` необов'язкове: клієнт шле його
 * лише бекенду, що його знає (`PublicConfigDto.gamesChannelEnabled`). `unlisted` (`PublicConfigDto.unlistedGames`) і `uiTheme` —
 * так само: старий бекенд полів не знає.
 */
export type GameInput = Omit<
  z.output<typeof gameObject>,
  'showInChannel' | 'unlisted' | 'uiTheme'
> & {
  showInChannel?: boolean;
  unlisted?: boolean;
  uiTheme?: ThemeId | null;
};

/**
 * Повна валідація гри. `timezone` — пояс гри (майстра на момент створення), потрібен для
 * перевірки, що день тижня першої сесії входить у `weekdays`.
 * Правила: рівно одне з `systemId`/`systemOther`; offline → `city`; `oneshot` → лише `none`;
 * weekly/biweekly → непорожні `weekdays`, що містять день `startsAt` (якщо дату задано);
 * none/monthly → `[]`; `minPlayers ≤ maxPlayers`; `startsAt` — ціла хвилина або `null`
 * (чернетка без дати; заборону поза чернеткою перевіряє бекенд).
 */
export function gameInputSchema(timezone: string) {
  return gameObject
    .partial(
      Object.fromEntries(Object.keys(GAME_DEFAULTS).map((k) => [k, true])) as {
        [K in keyof typeof GAME_DEFAULTS]: true;
      },
    )
    .transform((v): GameInput => ({ ...GAME_DEFAULTS, ...v }) as GameInput)
    .superRefine((g, ctx) => {
      const issue = (path: keyof GameInput, message: string) =>
        ctx.addIssue({ code: 'custom', path: [path], message });
      if ((g.systemId === null) === (g.systemOther === null)) {
        issue('systemId', 'Exactly one of systemId/systemOther is required');
      }
      if (g.format === 'offline' && g.city === null) issue('city', 'City is required offline');
      if (g.kind === 'oneshot' && g.recurrence !== 'none') {
        issue('recurrence', 'Oneshot cannot recur');
      }
      if (g.recurrence === 'weekly' || g.recurrence === 'biweekly') {
        if (g.weekdays.length === 0) issue('weekdays', 'Weekly rule requires weekdays');
        else if (
          g.startsAt !== null &&
          !g.weekdays.includes(toZoned(new Date(g.startsAt), timezone).weekday)
        ) {
          issue('weekdays', 'Weekdays must include the weekday of startsAt');
        }
      } else if (g.weekdays.length > 0) {
        issue('weekdays', 'Weekdays apply only to weekly/biweekly');
      }
      if (g.minPlayers > g.maxPlayers) issue('minPlayers', 'minPlayers must be ≤ maxPlayers');
      if (g.kind === 'oneshot' && g.sessionsEstimate !== null) {
        issue('sessionsEstimate', 'Sessions estimate applies only to a campaign or a module');
      }
      const overlap = safetyOverlap(g.lines, g.veils);
      if (overlap.warningIds.length || overlap.custom.length) {
        issue('veils', 'A topic cannot be both a line and a veil');
      }
    });
}

/**
 * Нове правило розкладу: тіло `PUT /api/games/:id/schedule` і
 * `POST /api/games/:id/convert-to-campaign`. Без `durationMinutes` (`startWindowMinutes`) —
 * лишається поточна (поточне).
 * Узгодженість із грою (дні тижня, `oneshot` → лише `none`) бекенд перевіряє через
 * `gameInputSchema` після злиття з поточною грою.
 */
export const scheduleRuleInputSchema = z
  .object({
    startsAt,
    durationMinutes: shape.durationMinutes.optional(),
    /** Без поля — лишається поточне вікно початку. */
    startWindowMinutes: startWindowMinutesSchema.optional(),
    recurrence: shape.recurrence,
    weekdays: shape.weekdays.default([]),
    /**
     * Лише для `convert-to-campaign`: на що перетворити ваншот (без поля — кампанія).
     * У `PUT /schedule` поле заборонене.
     */
    kind: z.enum(SERIES_KINDS).optional(),
  })
  .strict();
export type ScheduleRuleInput = z.input<typeof scheduleRuleInputSchema>;

/**
 * Тіло `POST /api/games/:id/kind`: опублікований модуль стає кампанією (зворотно — лише в
 * чернетці, через звичайне редагування).
 */
export const gameKindChangeSchema = z.object({ kind: z.literal('campaign') }).strict();
export type GameKindChange = z.input<typeof gameKindChangeSchema>;

/**
 * Часткове оновлення (`PATCH`): перевіряє лише форму переданих полів. Бекенд зливає
 * патч із поточною грою й валідує результат через `gameInputSchema`.
 */
export const gamePatchSchema = gameObject.partial();
export type GamePatch = z.output<typeof gamePatchSchema>;

/** Тіло `POST /api/games/:id/pause`: причина зі списку й необов'язковий коментар. */
export const pauseInputSchema = z
  .object({
    reason: z.enum(PAUSE_REASONS),
    note: optText(PAUSE_NOTE_MAX)
      .optional()
      .transform((n) => n ?? null),
  })
  .strict();
export type PauseInput = z.input<typeof pauseInputSchema>;

/**
 * Тіло `POST /api/games/:id/resume`: дата першої сесії після паузи (ціла хвилина) і
 * `recruit` — оголосити донабір (`showWhenFull = recruit`). Бекенд перевіряє лише розклад:
 * `startsAt` у майбутньому (інакше 422 `GAME_IN_PAST`) і, для щотижневого правила, на один із
 * днів `weekdays` у поясі гри (інакше 400 `VALIDATION` по `weekdays`); решту гри не валідує.
 */
export const resumeInputSchema = z.object({ startsAt, recruit: z.boolean() }).strict();
export type ResumeInput = z.input<typeof resumeInputSchema>;

export interface GameGmDto {
  publicId: string;
  nickname: string | null;
  avatarUrl: string | null;
  /** Майстра глобально заблоковано (позначка «Акаунт заблоковано»); інакше поля немає. */
  blocked?: true;
}

export interface GameSystemRefDto {
  id: number;
  name: string;
}

/** Картка гри (пошук, профілі, «Мої ігри»). */
export interface GameCardDto {
  id: number;
  title: string;
  /**
   * Короткий опис для картки: початок опису (до ~200 символів) одним рядком, без переносів;
   * обрізаний — з «…» в кінці. `null` — опису немає.
   */
  summary: string | null;
  coverUrl: string | null;
  /** `null` — система «Інша», див. `systemOther`. */
  system: GameSystemRefDto | null;
  systemOther: string | null;
  genreId: number;
  gm: GameGmDto;
  format: GameFormat;
  city: string | null;
  /** Найближча сесія ≥ зараз (ISO UTC), `null` — немає. */
  nextSessionAt: string | null;
  /**
   * Вікно початку найближчої сесії, хв (`nextSessionAt` … + стільки): приблизний час; `null` —
   * точний (або сесії немає). Матеріалізована сесія — її власне вікно, слот правила — вікно гри.
   */
  nextSessionWindowMinutes: number | null;
  /** IANA-пояс гри (у ньому задані `weekdays` і час сесій). */
  timezone: string;
  /** `maxPlayers − учасники`, не менше 0. */
  freeSlots: number;
  maxPlayers: number;
  priceUah: number | null;
  ageRating: AgeRating;
  kind: GameKind;
  language: GameLanguage;
  /** Орієнтовна кількість сесій (модуль, кампанія); `null` — не вказано. */
  sessionsEstimate: SessionsEstimate | null;
  /** Стиль гри (до `PLAY_STYLES_MAX`). */
  playStyles: PlayStyle[];
  status: GameStatus;
  /**
   * Опублікований загальний рейтинг майстра (1 знак після коми); `null` — ще немає
   * (менше 5 одиниць). Деталі (критерії, кількість) — лише в профілі.
   */
  gmRating: number | null;
  /** Рейтинг — «від постійних гравців» (`PublishedRatingDto.regulars`). */
  gmRegulars?: true;
  /** Основний клуб гри (План 84), якщо позначка видима. */
  club?: { id: number; name: string };
}

/** Картка «Мої ігри» (`GET /api/games/mine`, лише майстру): склад і нові заявки. */
/** Минулі ігри майстра — архів, що росте: «Мої ігри» віддають його сторінками (План 77). */
export const FINISHED_GAME_STATUSES = [
  'finished',
  'cancelled',
] as const satisfies readonly GameStatus[];
export type FinishedGameStatus = (typeof FINISHED_GAME_STATUSES)[number];
/** Сторінка минулих ігор одного статусу в «Моїх іграх» майстра. */
export const MY_GAMES_PAGE = 12;

/**
 * `GET /api/games/mine/overview`: поточні ігри майстра (чернетки, набір, триває, пауза) — усі;
 * завершені й скасовані — перша сторінка кожного; `more` — курсор далі, `totals` — скільки всього.
 */
export interface MyGamesOverviewDto {
  items: MyGameCardDto[];
  more: Partial<Record<FinishedGameStatus, number>>;
  totals: Partial<Record<FinishedGameStatus, number>>;
}

/** `GET /api/games/mine/history?status=&before=`. */
export interface MyGamesPageDto {
  items: MyGameCardDto[];
  nextCursor: number | null;
}

export const myGamesHistoryQuerySchema = z.object({
  status: z.enum(FINISHED_GAME_STATUSES),
  before: z
    .string()
    .regex(/^[1-9]\d{0,15}$/)
    .transform(Number)
    .optional(),
});

export interface MyGameCardDto extends GameCardDto {
  /** Дата старту (перша сесія правила, ISO UTC); `null` — чернетка, дату ще не визначено. */
  startsAt: string | null;
  minPlayers: number;
  /** Активні учасники (без майстра). */
  memberCount: number;
  /** Заявки зі статусом `pending`. */
  pendingApplications: number;
  /** Стан перегляду гри майстром (див. `SeenState`). */
  seen: SeenState;
  /** Давність гри (детектор «мертвих» ігор): `stale` — давно не проводилась, `dead` — «мертва». */
  staleness: StalenessState;
  /** Позначено «підозрілою» (накладання сесій з іншою грою майстра). */
  suspicious: boolean;
  /** Приховано із загального пошуку; старий бекенд ключа не знає. */
  unlisted?: boolean;
}

/** Вид гри 16+/18+/21+ для гостя чи молодшого за вікову позначку — рівно ці ключі. */
export interface RestrictedGameDto {
  id: number;
  title: string;
  gm: GameGmDto;
  ageRating: AgeRating;
  restricted: true;
}

/**
 * Стосунок глядача до гри (лише в `GET /api/games/:id` для автентифікованого глядача, що
 * бачить повний вид): `pending` — є активна заявка (`applicationId`); `banned` — бан у
 * цій грі; `blacklisted` — у чорному списку майстра.
 */
export const VIEWER_RELATIONS = [
  'gm',
  'member',
  'pending',
  'banned',
  'blacklisted',
  'none',
] as const;
export type ViewerRelation = (typeof VIEWER_RELATIONS)[number];

export interface GameViewerDto {
  relation: ViewerRelation;
  /** Id активної (`pending`) заявки глядача; інакше `null`. */
  applicationId: number | null;
  /** Колись був учасником, але вже ні (є лише тоді — для входу в «вихідні» оцінки). */
  wasMember?: true;
  /** Глядач — співмайстер гри (План 70): керує розкладом; інакше поля немає. */
  coGm?: true;
}

/**
 * Чому допису немає чи він чекає: `links` — у назві, системі чи місті є посилання, згадка, тег,
 * команда, телефон або пошта; `text` — текст заборонено правилами; `limit` — вичерпано денну межу
 * нових дописів майстра; `unknown` — невідомо, чи вийшов допис (може бути в каналі, навіть якщо
 * показ уже вимкнено); `error` — Telegram відмовив.
 */
export type GameChannelPostReason = 'links' | 'text' | 'limit' | 'unknown' | 'error';

/**
 * Стан допису гри в Telegram-каналі; `removing` — прибирається; `blocked` — не публікується з
 * `reason` (`links`, `text`).
 */
export interface GameChannelPostDto {
  state: 'pending' | 'posted' | 'removing' | 'failed' | 'blocked';
  reason?: GameChannelPostReason;
  /** Посилання на допис; `null` — його ще немає або канал без публічної назви. */
  url: string | null;
}

/** Повна гра — для майстра й учасників (`game_members`). */
export interface GameDto extends Omit<GameInput, 'systemId'> {
  id: number;
  /** Заклад гри (План 86); немає — без закладу (чи відхилений — його бачить лише майстер). */
  venue?: GameVenueDto;
  /** Клуби гри (План 84), лише видимі; немає — без клубу. */
  clubs?: { main: { id: number; name: string } | null; partners: { id: number; name: string }[] };
  system: GameSystemRefDto | null;
  gm: GameGmDto;
  timezone: string;
  status: GameStatus;
  nextSessionAt: string | null;
  /** Див. `GameCardDto.nextSessionWindowMinutes`. */
  nextSessionWindowMinutes: number | null;
  freeSlots: number;
  publishedAt: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  cancelledAt: string | null;
  /** Коли кампейн поставлено на паузу; `null` — не на паузі. */
  pausedAt: string | null;
  /** Причина паузи (лише майстру й активним учасникам); `null` — не на паузі. */
  pauseReason: PauseReason | null;
  /** Коментар до паузи (лише майстру й активним учасникам). */
  pauseNote: string | null;
  createdAt: string;
  updatedAt: string;
  /** Опублікований загальний рейтинг майстра (див. `GameCardDto.gmRating`). */
  gmRating: number | null;
  /** Рейтинг — «від постійних гравців» (`PublishedRatingDto.regulars`). */
  gmRegulars?: true;
  /** Гру закрила адміністрація (вкладка «Мертві ігри»). */
  closedByAdmin: boolean;
  /** Лише у `GET /api/games/:id` для автентифікованого глядача. */
  viewer?: GameViewerDto;
  /** Лише у `GET /api/games/:id` і лише тому, хто сам заблокував майстра цієї гри. */
  blockedGm?: true;
  /**
   * Лише у `GET /api/games/:id` і лише тому, хто сам заблокував когось із `pending`-заявників чи
   * активних учасників (без імені, один знак для обох випадків). Майстру цієї гри — ніколи; у
   * грі, що вже не триває, його немає.
   */
  blockedPlayer?: true;
  /**
   * Лише у `GET /api/games/:id` для автентифікованого глядача: стан до цього запиту (сам
   * запит позначає гру переглянутою).
   */
  seen?: SeenState;
  /** Лише майстру (як і `showInChannel`): допис у Telegram-каналі; `null` — немає. */
  channelPost?: GameChannelPostDto | null;
  /** Лише у `GET /api/games/:id`: майстер «Радий новачкам» (План 69); інакше поля немає. */
  gmWelcomesNewcomers?: true;
}

/** Поля гри лише для майстра. */
export const GAME_GM_FIELDS = [
  'showInChannel',
  'channelPost',
  'autoProgress',
  'showOnPartners',
] as const;

/** Приватні поля гри: лише майстру й учасникам. */
export const GAME_PRIVATE_FIELDS = ['address', 'channelLinks', 'pauseReason', 'pauseNote'] as const;

/** Публічний повний вид (сторонній користувач, що проходить вікову позначку). */
export type PublicGameDto = Omit<GameDto, (typeof GAME_PRIVATE_FIELDS)[number]>;

/** Відповідь `GET /api/games/:id`. */
export type GameViewDto = GameDto | PublicGameDto | RestrictedGameDto;

export const isRestrictedGame = (g: object): g is RestrictedGameDto =>
  'restricted' in g && g.restricted === true;

// ---------- пошук ----------

/**
 * `gm_rating` — за опублікованим рейтингом майстра спадно (ігри майстрів без рейтингу — після);
 * як і в інших сортуваннях, ігри, що вже йдуть, — у кінці.
 */
export const SEARCH_SORTS = ['soonest', 'newest', 'gm_rating'] as const;
export type SearchSort = (typeof SEARCH_SORTS)[number];

export const PRICE_MODES = ['any', 'free', 'paid'] as const;

/** Найбільше вікно `dateTo − dateFrom`, діб. */
export const MAX_DATE_WINDOW_DAYS = 366;

/** Необов'язковий рядок-фільтр: обрізається, порожній → відсутній. */
const optFilter = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((s) => (s ? s : undefined));

const idList = z.array(z.number().int().positive()).max(50);

/** «Інша система» (не з каталогу) у фільтрі: лише / крім. */
export const SEARCH_OTHER_SYSTEM = ['only', 'exclude'] as const;
export type SearchOtherSystem = (typeof SEARCH_OTHER_SYSTEM)[number];

/** Найбільше майстрів у фільтрі `gmPublicIds`. */
export const SEARCH_GMS_MAX = 10;
/** `publicId` майстрів без повторів; чи існує такий майстер, не перевіряється. */
const gmIdList = z
  .array(z.string().trim().min(1).max(32))
  .transform((ids) => [...new Set(ids)])
  .refine((ids) => ids.length <= SEARCH_GMS_MAX, `at most ${SEARCH_GMS_MAX} game masters`);

const calendarSchema = z
  .object({
    mode: z.enum(['off', 'mine', 'custom']),
    availability: availabilityInputSchema.optional(),
    includePartial: z.boolean().default(false),
    /** Непозначений час теж підходить; не задано — лише коли вільного в календарі немає. */
    includeUnmarked: z.boolean().optional(),
  })
  .strict()
  .refine((c) => (c.mode === 'custom') === (c.availability !== undefined), {
    message: 'availability is required for custom mode and only allowed there',
    path: ['availability'],
  });

/**
 * Тіло `POST /api/games/search`.
 * - `city`, `platform` — точний збіг без урахування регістру;
 * - `experience` — ігри з цим рівнем або з `any`; `any` — без фільтра;
 * - `priceMode: 'free'` — лише безкоштовні; `priceMax` — ціна ≤ max (з `any` — ще й безкоштовні);
 * - `dateFrom`/`dateTo` — момент часу (ISO з поясом): є сесія в `[max(dateFrom, зараз), dateTo)`;
 *   вікно не довше `MAX_DATE_WINDOW_DAYS`;
 * - видимі: `recruiting` (повна — лише з `showWhenFull`), `started` — лише з `showWhenFull`;
 * - гра з віковою позначкою, якої глядач не проходить, з будь-яким детальним фільтром
 *   (усе, крім `ageRatings`/`sort`/`cursor`/`limit`) не видається взагалі;
 * - `hasSafetyTools` — лише ігри з хоча б одним інструментом безпеки, межею чи завісою;
 * - `newcomers` — «Для новачків» (План 69): ігри з досвідом «для новачків» або (досвід «будь-який»)
 *   майстра з позначкою «Радий новачкам»;
 * - `sessionsEstimates` — модулі й кампанії з однією з цих орієнтовних тривалостей; `playStyles` —
 *   ігри, що мають хоча б один із цих стилів (План 68);
 * - `gmPublicIds` — лише ігри цих майстрів (до `SEARCH_GMS_MAX`); невідомий, видалений, забанений чи
 *   заблокований глядачем майстер просто не дає збігів;
 * - виключення (`exclude*`, План 59): `excludeSystemIds`, `excludeGenreIds`, `excludeGmPublicIds` —
 *   без ігор із цими системами / жанрами / майстрами (гра з «іншою системою» під виключення систем не
 *   потрапляє); `otherSystem` — «інша система» (не з каталогу): `only` додає такі ігри до вибраних
 *   систем (без вибраних — лише вони), `exclude` — без них; `excludePlatform` — «крім цієї платформи»;
 * - `calendar` — фільтр відповідності календарю гравця на 4 тижні (`FIT_HORIZON_DAYS`):
 *   `full` проходить завжди, `partial` — лише з `includePartial`; непозначений час — за
 *   `includeUnmarked`;
 * - `cursor` — непрозорий рядок з `nextCursor` попередньої сторінки (з тим самим `sort`).
 */
export const searchFiltersSchema = z
  .object({
    systemIds: idList.optional(),
    excludeSystemIds: idList.optional(),
    otherSystem: z.enum(SEARCH_OTHER_SYSTEM).optional(),
    genreIds: idList.optional(),
    excludeGenreIds: idList.optional(),
    format: z.enum(GAME_FORMATS).optional(),
    city: optFilter(80),
    kind: z.enum(GAME_KINDS).optional(),
    dateFrom: z.iso.datetime({ offset: true }).optional(),
    dateTo: z.iso.datetime({ offset: true }).optional(),
    priceMode: z.enum(PRICE_MODES).default('any'),
    priceMax: z.number().int().min(0).max(100_000).optional(),
    ageRatings: z.array(z.enum(AGE_RATINGS)).max(AGE_RATINGS.length).optional(),
    experience: z.enum(GAME_EXPERIENCE).optional(),
    platform: optFilter(60),
    /** `platform` — «крім цієї» (ігри без платформи теж підходять). */
    excludePlatform: z.boolean().optional(),
    language: z.enum(GAME_LANGUAGES).optional(),
    /** Лише модулі й кампанії з однією з цих тривалостей (ваншоти не потрапляють). */
    sessionsEstimates: z
      .array(z.enum(SESSIONS_ESTIMATES))
      .min(1)
      .max(SESSIONS_ESTIMATES.length)
      .optional(),
    /** Ігри, що мають хоча б один із цих стилів. */
    playStyles: z.array(z.enum(PLAY_STYLES)).min(1).max(PLAY_STYLES.length).optional(),
    hasFreeSlots: z.boolean().optional(),
    excludeWarningIds: idList.optional(),
    /** Лише ігри з хоча б одним інструментом безпеки, межею чи завісою. */
    hasSafetyTools: z.boolean().optional(),
    /** «Для новачків»: досвід «для новачків» або майстер «Радий новачкам» (не «для досвідчених»). */
    newcomers: z.boolean().optional(),
    /** Лише ігри цього клубу (основного чи партнерського, План 84). */
    clubId: z.number().int().positive().optional(),
    /** Лише ігри цих майстрів. */
    gmPublicIds: gmIdList.optional(),
    /** Без ігор цих майстрів (без блокування). */
    excludeGmPublicIds: gmIdList.optional(),
    calendar: calendarSchema.default({ mode: 'off', includePartial: false }),
    sort: z.enum(SEARCH_SORTS).default('soonest'),
    cursor: z.string().max(512).optional(),
    limit: z.number().int().min(1).max(50).default(20),
  })
  .strict()
  .superRefine((f, ctx) => {
    if (!f.dateFrom || !f.dateTo) return;
    const span = Date.parse(f.dateTo) - Date.parse(f.dateFrom);
    if (span <= 0) {
      ctx.addIssue({ code: 'custom', path: ['dateTo'], message: 'dateFrom must be before dateTo' });
    } else if (span > MAX_DATE_WINDOW_DAYS * 86_400_000) {
      ctx.addIssue({
        code: 'custom',
        path: ['dateTo'],
        message: `Date window must not exceed ${MAX_DATE_WINDOW_DAYS} days`,
      });
    }
  });

export type SearchFilters = z.output<typeof searchFiltersSchema>;
export type SearchFiltersInput = z.input<typeof searchFiltersSchema>;

/** Скільки майстрів на сторінці `POST /api/games/search/gms`. */
export const SEARCH_GMS_PAGE = 20;

/**
 * Тіло `POST /api/games/search/gms` — майстри для фільтра `gmPublicIds`. Метод POST, бо `filters` —
 * те саме тіло, що в пошуку (зокрема власний календар, який не має потрапляти в адресу).
 * - `filters` — решта вибраних фільтрів; `gmPublicIds`, `sort`, `cursor`, `limit` у них не діють;
 * - `q` — частина ніка без урахування регістру;
 * - `publicIds` — лише ці майстри: підписи вибраних, усі на одній сторінці (`cursor` не діє). Без
 *   ігор за цими `filters` — з `games: 0`; у відповіді немає лише тих, кого вибрати вже не можна
 *   (невідомий, видалений, забанений, заблокований глядачем);
 * - `cursor` — `nextCursor` попередньої сторінки.
 */
export const searchGmsInputSchema = z
  .object({
    filters: searchFiltersSchema.prefault({}),
    q: optFilter(32),
    publicIds: gmIdList.optional(),
    cursor: z.string().max(256).optional(),
  })
  .strict();
export type SearchGmsInput = z.input<typeof searchGmsInputSchema>;

export interface SearchGmDto {
  publicId: string;
  nickname: string;
  avatarUrl: string | null;
  /** Опублікований загальний рейтинг майстра (див. `GameCardDto.gmRating`). */
  rating: number | null;
  regulars?: true;
  /** Скільки його ігор знайде глядач за цими фільтрами. */
  games: number;
}

/** За ніком; короткі чи порожні `items` з не-`null` курсором — «перегляд обмежено», як у пошуку. */
export interface SearchGmsDto {
  items: SearchGmDto[];
  nextCursor: string | null;
}

/**
 * Картка в результатах пошуку; `fit` — лише коли увімкнено календарний фільтр; `fitUnmarked` —
 * серед придатних сесій є на непозначений у календарі час.
 */
export type SearchGameCardDto = GameCardDto & { fit?: 'full' | 'partial'; fitUnmarked?: true };

/** Відповідь `POST /api/games/search`. */
export interface SearchResultDto {
  items: (SearchGameCardDto | RestrictedGameDto)[];
  /**
   * `null` — сторінок більше немає. Порожні (чи короткі) `items` з не-`null` курсором
   * означають «перегляд обмежено — продовжуйте з цим курсором».
   */
  nextCursor: string | null;
}
