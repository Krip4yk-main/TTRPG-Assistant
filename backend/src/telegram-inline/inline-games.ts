import type { GameCardDto, InlineGameDto } from '@nri/shared';
import type { AppDeps } from '../app.js';
import { searchGames } from '../games/games.search.js';
import { digestWhen } from '../marketing/digest.js';

/** Скільки ігор показує inline-режим (Telegram приймає до 50). */
export const INLINE_GAMES_LIMIT = 20;
/** Мітка джерела переходів з inline-режиму. */
const SOURCE = 'tg_inline';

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
export async function inlineGames(deps: AppDeps, q: string): Promise<InlineGameDto[]> {
  const base = deps.env.PUBLIC_BASE_URL.replace(/\/+$/, '');
  const https = base.startsWith('https://');
  const { items } = await searchGames(deps, undefined, {
    hasFreeSlots: true,
    sort: 'soonest',
    limit: 50,
  });
  return items
    .filter((c): c is GameCardDto => 'freeSlots' in c && c.ageRating === 'none')
    .filter((g) => matches(g, q))
    .slice(0, INLINE_GAMES_LIMIT)
    .map((g) => {
      const url = `${base}/games/${g.id}?utm_source=${SOURCE}`;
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
