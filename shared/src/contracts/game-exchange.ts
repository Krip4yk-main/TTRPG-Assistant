import { z } from 'zod';
import type { AgeRating } from '../age.js';
import { AGE_RATINGS, GAME_FORMATS, GAME_LANGUAGES } from './games.js';

/**
 * Обмін іграми з сайтами-партнерами (План 93). Ми віддаємо стрічку своїх ігор за ключем партнера
 * (`GET /api/exchange/:key/games.json`) і раз на 30 хв забираємо стрічку партнера за адресою, яку
 * він дав. Формат — `GAME_FEED_FORMAT` версії `GAME_FEED_VERSION`, той самий в обидва боки.
 * Віддаємо лише відкриті ігри в наборі, де майстер увімкнув «Показувати на сайтах-партнерах».
 */
export const GAME_FEED_FORMAT = 'nri-games-feed';
export const GAME_FEED_VERSION = 1;
/** Ключ партнера для нашої стрічки. */
export const GAME_FEED_KEY_RE = /^[0-9a-f]{32}$/;
/** Скільки ігор беремо з однієї стрічки партнера і скільки віддаємо в нашій. */
export const GAME_FEED_ITEMS_MAX = 500;
/** Як часто забираємо стрічки партнерів. */
export const GAME_FEED_PULL_EVERY_MS = 30 * 60_000;
export const GAME_FEED_TIMEOUT_MS = 10_000;
export const GAME_FEED_MAX_BYTES = 2 * 1024 * 1024;
export const GAME_FEED_DESCRIPTION_MAX = 300;
/** Скільки чужих ігор показує блок у пошуку. */
export const PARTNER_GAMES_LIMIT = 20;
/** Чужі ігри з цими віковими позначками не беремо: вік гравця там перевіряє інший сайт. */
export const PARTNER_GAMES_SKIPPED_AGES = ['18+', '21+'] as const satisfies readonly AgeRating[];

const text = (max: number) => z.string().trim().min(1).max(max);
const optText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => (v ? v : null));

/** Одна гра в стрічці. Невідомі поля ігноруються — партнер може віддавати більше. */
export const gameFeedItemSchema = z.object({
  /** Сталий ідентифікатор гри на сайті-джерелі. */
  id: z.union([z.string().trim().min(1).max(64), z.number().int().nonnegative()]).transform(String),
  /** Сторінка гри на сайті-джерелі (лише https). */
  url: z.url({ protocol: /^https$/ }).max(512),
  title: text(120),
  /** Назва системи, як на сайті-джерелі; `null` — не вказано. */
  system: optText(80),
  format: z.enum(GAME_FORMATS),
  city: optText(80),
  platform: optText(60),
  /** Найближча сесія; `null` — дату ще не призначено. */
  startsAt: z.iso.datetime({ offset: true }).nullable(),
  seats: z.object({
    free: z.number().int().min(0).max(100),
    total: z.number().int().min(1).max(100),
  }),
  language: z.enum(GAME_LANGUAGES),
  ageRating: z.enum(AGE_RATINGS),
  /** Ціна за сесію в гривнях; `0` — безплатно; `null` — не вказано. */
  priceUah: z.number().int().min(0).max(100_000).nullable(),
  /** Як підписаний майстер на сайті-джерелі. */
  gm: optText(40),
  description: optText(GAME_FEED_DESCRIPTION_MAX * 4).transform((v) =>
    v ? Array.from(v).slice(0, GAME_FEED_DESCRIPTION_MAX).join('') : null,
  ),
});
export type GameFeedItem = z.output<typeof gameFeedItemSchema>;
export type GameFeedItemInput = z.input<typeof gameFeedItemSchema>;

/** Заголовок стрічки; `items` розбираються поодинці (зіпсована гра не ламає решту). */
export const gameFeedSchema = z.object({
  format: z.literal(GAME_FEED_FORMAT),
  version: z.literal(GAME_FEED_VERSION),
  /** Назва й адреса сайту-джерела. */
  source: z.object({ name: text(80), url: z.url({ protocol: /^https$/ }).max(512) }),
  generatedAt: z.iso.datetime({ offset: true }),
  items: z.array(z.unknown()).max(GAME_FEED_ITEMS_MAX * 2),
});

/** Наша стрічка (`GET /api/exchange/:key/games.json`). */
export interface GameFeedDto {
  format: typeof GAME_FEED_FORMAT;
  version: typeof GAME_FEED_VERSION;
  source: { name: string; url: string };
  generatedAt: string;
  items: GameFeedItemInput[];
}

/** Чужа гра в блоці на пошуку. */
export interface PartnerGameDto {
  id: number;
  partner: { name: string };
  title: string;
  system: string | null;
  format: (typeof GAME_FORMATS)[number];
  city: string | null;
  platform: string | null;
  startsAt: string | null;
  seats: { free: number; total: number };
  language: (typeof GAME_LANGUAGES)[number];
  ageRating: AgeRating;
  priceUah: number | null;
  gm: string | null;
  description: string | null;
}

/** `POST /api/partner-games/search` — тіло: ті самі фільтри, що й у пошуку ігор. */
export interface PartnerGamesDto {
  /** `false` — вибрано фільтр, якого в чужих іграх немає: блок не показується. */
  applicable: boolean;
  items: PartnerGameDto[];
}

export const PARTNER_FEED_ERRORS = [
  'invalid_url',
  'blocked_address',
  'dns_failed',
  'connect_failed',
  'timeout',
  'redirect',
  'too_large',
  'http_gone',
  'http_status',
  'bad_content',
  'bad_format',
] as const;
export type PartnerFeedError = (typeof PARTNER_FEED_ERRORS)[number];

/** Налаштування обміну для партнера (адмінка). */
export const partnerFeedSettingsSchema = z
  .object({
    /** Адреса стрічки партнера; `null` — їхніх ігор не беремо (обмін в один бік). */
    importUrl: z.url({ protocol: /^https$/ }).max(512).nullable(),
    /** Віддавати партнеру нашу стрічку (потрібен ключ). */
    exportEnabled: z.boolean(),
    /** Показувати чужі ігри на нашому сайті. */
    importEnabled: z.boolean(),
  })
  .strict();
export type PartnerFeedSettingsInput = z.input<typeof partnerFeedSettingsSchema>;

/** Чужа гра в адмінці. */
export interface AdminPartnerGameDto {
  id: number;
  title: string;
  url: string;
  startsAt: string | null;
  /** Не пройшла перевірку текстів — на сайті не показується. */
  textBlocked: boolean;
  /** Приховала адміністрація. */
  hidden: boolean;
  /** Пропущена за віком (18+, 21+). */
  ageSkipped: boolean;
}

/** `GET /api/admin/partners/:id/feed`. */
export interface AdminPartnerFeedDto {
  /** Діє співпраця «Обмін іграми». */
  live: boolean;
  importUrl: string | null;
  importEnabled: boolean;
  exportEnabled: boolean;
  /** Ключ нашої стрічки для партнера; `null` — ще не створено. */
  exportKey: string | null;
  lastPullAt: string | null;
  lastError: PartnerFeedError | null;
  games: AdminPartnerGameDto[];
  /** За 30 днів: переходи на сайт партнера й завантаження нашої стрічки партнером. */
  stats: { clicks: number; pulls: number };
}
