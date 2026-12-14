// Без zod: файл потрапляє в початковий бандл сайту. Схема запиту — у `contracts/visits.ts`.

/**
 * Звідки прийшли люди (План 79): лише лічильники «день × джерело × подія», без даних про людину.
 * Джерело — мітка `utm_source` посилання або сайт, з якого перейшли; `none` — без мітки.
 */
export const TRAFFIC_SOURCES = [
  'tg',
  'tg_inline',
  'bot',
  'ig',
  'threads',
  'tiktok',
  'yt',
  'fb',
  'x',
  'search',
  'digest',
  'announce',
  'other',
  'none',
] as const;
export type TrafficSource = (typeof TRAFFIC_SOURCES)[number];

/** `visit` — відкриття сайту за посиланням; решта — дії, зроблені після нього. */
export const TRAFFIC_METRICS = ['visit', 'signup', 'application', 'game', 'poll'] as const;
export type TrafficMetric = (typeof TRAFFIC_METRICS)[number];

/** Заголовок запиту з джерелом: сайт додає його, доки відкрито вкладку (ніде не зберігаючи). */
export const TRAFFIC_HEADER = 'x-nri-source';

const ALIASES: Readonly<Record<string, TrafficSource>> = {
  telegram: 'tg',
  tg_digest: 'tg',
  instagram: 'ig',
  youtube: 'yt',
  facebook: 'fb',
  twitter: 'x',
  week: 'digest',
};

/** Мітка посилання → джерело; невідома — `other`, порожня — `null`. */
export function trafficSource(tag: unknown): TrafficSource | null {
  if (typeof tag !== 'string') return null;
  const t = tag.trim().toLowerCase();
  if (!t) return null;
  if ((TRAFFIC_SOURCES as readonly string[]).includes(t)) return t as TrafficSource;
  return Object.hasOwn(ALIASES, t) ? ALIASES[t]! : 'other';
}

export const TRAFFIC_DAYS = [7, 30, 90] as const;
export type TrafficDays = (typeof TRAFFIC_DAYS)[number];

export type TrafficCounts = Record<TrafficMetric, number>;

/** `GET /api/admin/traffic?days=7|30|90`: підсумок за джерелами й за днями (за Києвом). */
export interface TrafficDto {
  from: string;
  to: string;
  /** Лише джерела, де щось було; найбільше відкриттів — перші, `none` — останнє. */
  sources: ({ source: TrafficSource } & TrafficCounts)[];
  /** Лише дні, коли щось було; найновіші — перші. */
  days: ({ day: string; sources: ({ source: TrafficSource } & TrafficCounts)[] } & TrafficCounts)[];
}
