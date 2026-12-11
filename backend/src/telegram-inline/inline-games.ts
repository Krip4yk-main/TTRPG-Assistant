import {
  type GameCardDto,
  type InlineGameDto,
  LANDING_CITIES,
  type SearchFiltersInput,
} from '@nri/shared';
import type { AppDeps } from '../app.js';
import { searchGames } from '../games/games.search.js';
import { digestWhen } from '../marketing/digest.js';

/** Скільки ігор показує inline-режим (Telegram приймає до 50). */
export const INLINE_GAMES_LIMIT = 20;
/** Скільки найближчих ігор береться з пошуку (далі — фільтр за набраним). */
const POOL = 50;
/** Скільки живе список ігор у пам'яті: кожна літера в `@бот …` — новий запит. */
const POOL_TTL_MS = 30_000;
const pools = new Map<string, { at: number; items: GameCardDto[] }>();

const norm = (s: string): string =>
  s.toLowerCase().replace(/['ʼ’]/g, '’').replace(/\s+/g, ' ').trim();

/** Чи підходить гра під набране: кожне слово є в назві, системі чи місті. */
function matches(g: GameCardDto, q: string): boolean {
  const words = norm(q).split(' ').filter(Boolean);
  if (words.length === 0) return true;
  const hay = norm([g.title, g.system?.name, g.systemOther, g.city].filter(Boolean).join(' '));
  return words.every((w) => hay.includes(w));
}

const oneLine = (s: string): string =>
  s
    .replace(/\p{Cf}/gu, '')
    .replace(/\p{Cc}/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * Найближчі відкриті ігри з вільними місцями (як у гостьовому пошуку), відфільтровані за набраним
 * текстом, — готові оголошення для inline-режиму бота.
 */
export async function inlineGames(
  deps: AppDeps,
  q: string,
  source: 'tg_inline' | 'tg_games' = 'tg_inline',
): Promise<InlineGameDto[]> {
  const base = deps.env.PUBLIC_BASE_URL.replace(/\/+$/, '');
  const https = base.startsWith('https://');
  // Місто в запиті («львів») — фільтр пошуку, а не лише відбір серед найближчих 50 ігор.
  const nq = norm(q);
  const city = LANDING_CITIES.find((c) => ` ${nq} `.includes(` ${norm(c.name)} `));
  const rest = city ? ` ${nq} `.replace(` ${norm(city.name)} `, ' ').trim() : nq;
  const items = await pool(deps, city ? { format: 'offline', city: city.name } : {});
  return items
    .filter((g) => matches(g, rest))
    .slice(0, INLINE_GAMES_LIMIT)
    .map((g) => {
      const url = `${base}/games/${g.id}?utm_source=${source}`;
      const system = g.system?.name ?? g.systemOther;
      const place =
        g.format === 'online' ? 'Онлайн' : `Наживо${g.city ? `, ${oneLine(g.city)}` : ''}`;
      const when = digestWhen(g);
      const meta = [system ? oneLine(system) : null, place].filter(Boolean).join(' · ');
      const lines = [
        oneLine(g.title),
        meta,
        when,
        `Вільних місць: ${g.freeSlots} з ${g.maxPlayers}`,
        g.priceUah ? `${g.priceUah} грн за сесію` : 'Безкоштовно',
        '',
        url,
      ].filter((s): s is string => s !== null);
      return {
        id: g.id,
        title: oneLine(g.title),
        description: [meta, when].filter(Boolean).join(' · '),
        text: lines.join('\n'),
        url,
        thumbUrl: g.coverUrl?.startsWith('https://')
          ? g.coverUrl
          : https
            ? `${base}/api/og/games/${g.id}/image.png`
            : null,
      };
    });
}

/** Найближчі відкриті ігри з місцями за фільтром — з пам'яті на `POOL_TTL_MS`. */
async function pool(deps: AppDeps, filters: SearchFiltersInput): Promise<GameCardDto[]> {
  const key = JSON.stringify(filters);
  const hit = pools.get(key);
  if (hit && Date.now() - hit.at < POOL_TTL_MS) return hit.items;
  const { items } = await searchGames(deps, undefined, {
    ...filters,
    hasFreeSlots: true,
    sort: 'soonest',
    limit: POOL,
  });
  const cards = items.filter((c): c is GameCardDto => 'freeSlots' in c && c.ageRating === 'none');
  if (pools.size > 100) pools.clear();
  pools.set(key, { at: Date.now(), items: cards });
  return cards;
}

/** Для тестів: скинути список у пам'яті. */
export function clearInlinePool(): void {
  pools.clear();
}
