import { Router } from 'express';
import { inArray } from 'drizzle-orm';
import {
  DEFAULT_TIMEZONE,
  normalizeTimezone,
  type GameCardDto,
  type WeeklyDigestDto,
} from '@nri/shared';
import type { AppDeps } from '../app.js';
import { requireActive, requireAuth } from '../auth/session.middleware.js';
import { games } from '../db/schema/index.js';
import { searchGames } from '../games/games.search.js';
import { requireStaff } from '../moderation/permissions.js';

/** Скільки днів наперед бере дайджест. */
export const DIGEST_DAYS = 7;
/** Найбільше ігор у тексті (одна сторінка пошуку). */
const DIGEST_LIMIT = 50;
/** Мітка джерела в посиланнях дайджесту. */
const SOURCE = 'digest';

const zoneOf = (tz: string): string => {
  try {
    new Intl.DateTimeFormat('uk-UA', { timeZone: tz });
    return normalizeTimezone(tz);
  } catch {
    return DEFAULT_TIMEZONE;
  }
};

const dayMonth = (d: Date, timeZone: string) =>
  new Intl.DateTimeFormat('uk-UA', { timeZone, day: 'numeric', month: 'long' }).format(d);

const when = (iso: string, timeZone: string) => {
  const d = new Date(iso);
  const day = new Intl.DateTimeFormat('uk-UA', {
    timeZone,
    weekday: 'short',
    day: 'numeric',
    month: 'long',
  }).format(d);
  const time = new Intl.DateTimeFormat('uk-UA', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(d);
  return `${day}, ${time} (${timeZone})`;
};

/** Рядок гри: назва — система · формат · коли · місця · ціна[ · для новачків]. */
function gameLine(g: GameCardDto, beginner: boolean): string {
  const zone = zoneOf(g.timezone);
  const parts = [
    g.system?.name ?? g.systemOther,
    g.format === 'online' ? 'Онлайн' : `Наживо${g.city ? `, ${g.city}` : ''}`,
    g.nextSessionAt ? when(g.nextSessionAt, zone) : null,
    `вільних місць: ${g.freeSlots}`,
    g.priceUah ? `${g.priceUah} грн за сесію` : 'безкоштовно',
    beginner ? 'для новачків' : null,
  ].filter((s): s is string => !!s);
  return `• ${g.title.replace(/\s+/g, ' ').trim()} — ${parts.join(' · ')}`;
}

/**
 * Текст «Відкриті ігри на тиждень» для каналу й соцмереж: ті самі ігри, що бачить гість у пошуку
 * (опубліковані, не приховані, без вікових) з вільними місцями й сесією протягом `DIGEST_DAYS` днів, найближчі
 * першими. Посилання — окремим рядком (у соцмережах його кидають першим коментарем), з міткою
 * джерела.
 */
export async function weeklyDigest(deps: AppDeps, now = new Date()): Promise<WeeklyDigestDto> {
  const base = deps.env.PUBLIC_BASE_URL.replace(/\/+$/, '');
  const to = new Date(now.getTime() + DIGEST_DAYS * 86_400_000);
  const { items } = await searchGames(deps, undefined, {
    dateFrom: now.toISOString(),
    dateTo: to.toISOString(),
    sort: 'soonest',
    limit: DIGEST_LIMIT,
  });
  // Лише ігри з вільними місцями: повна гра з «показувати повною» в пошуку є, а в дайджесті — ні.
  const cards = items.filter((c): c is GameCardDto => 'freeSlots' in c && c.freeSlots > 0);
  const beginners = new Set(
    cards.length === 0
      ? []
      : (
          await deps.db
            .select({ id: games.id, experience: games.experience })
            .from(games)
            .where(
              inArray(
                games.id,
                cards.map((c) => c.id),
              ),
            )
        )
          .filter((r) => r.experience === 'beginner')
          .map((r) => r.id),
  );

  const range = `${dayMonth(now, DEFAULT_TIMEZONE)} — ${dayMonth(to, DEFAULT_TIMEZONE)}`;
  const lines = [`Відкриті ігри на тиждень (${range})`, ''];
  if (cards.length === 0) {
    lines.push('Цього тижня відкритих ігор поки немає. Оголосіть свою — це безкоштовно.', '');
  } else {
    for (const g of cards) {
      lines.push(
        gameLine(g, beginners.has(g.id)),
        `${base}/games/${g.id}?utm_source=${SOURCE}`,
        '',
      );
    }
  }
  lines.push(`Усі ігри: ${base}/games?utm_source=${SOURCE}`);
  return {
    from: now.toISOString(),
    to: to.toISOString(),
    count: cards.length,
    text: lines.join('\n'),
  };
}

/** `/api/admin/digest` — дайджест тижня для адміна й власника. */
export function adminDigestRouter(deps: AppDeps): Router {
  const router = Router();
  router.get('/', requireAuth(deps), requireActive, requireStaff('admin'), async (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(await weeklyDigest(deps));
  });
  return router;
}
