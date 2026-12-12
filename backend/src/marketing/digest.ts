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
import { renderPng } from '../seo/og-image.js';
import { channelDigestStatus } from './channel-digest.js';
import { digestSvg } from './digest-image.js';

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
  const parts = [
    g.system?.name ?? g.systemOther,
    g.format === 'online' ? 'Онлайн' : `Наживо${g.city ? `, ${g.city}` : ''}`,
    digestWhen(g),
    `вільних місць: ${g.freeSlots}`,
    g.priceUah ? `${g.priceUah} грн за сесію` : 'безкоштовно',
    beginner ? 'для новачків' : null,
  ].filter((s): s is string => !!s);
  return `• ${g.title.replace(/\s+/g, ' ').trim()} — ${parts.join(' · ')}`;
}

/** Ігри дайджесту: з вільними місцями й сесією протягом тижня, найближчі першими. */
export interface DigestGames {
  from: Date;
  to: Date;
  cards: GameCardDto[];
  /** Ігри, позначені «для новачків». */
  beginners: Set<number>;
}

/**
 * Ті самі ігри, що бачить гість у пошуку (опубліковані, не приховані, без вікових), з вільними
 * місцями й сесією протягом `DIGEST_DAYS` днів, найближчі першими.
 */
export async function digestGames(deps: AppDeps, now = new Date()): Promise<DigestGames> {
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
  return { from: now, to, cards, beginners };
}

/** «11 грудня — 18 грудня» (київський час). */
export const digestRange = (d: Pick<DigestGames, 'from' | 'to'>): string =>
  `${dayMonth(d.from, DEFAULT_TIMEZONE)} — ${dayMonth(d.to, DEFAULT_TIMEZONE)}`;

/** «сб, 19 грудня, 19:00 (Europe/Kyiv)» — найближча сесія в поясі гри. */
export const digestWhen = (g: GameCardDto): string | null =>
  g.nextSessionAt ? when(g.nextSessionAt, zoneOf(g.timezone)) : null;

/**
 * Текст «Відкриті ігри на тиждень» для каналу й соцмереж. Посилання — окремим рядком (у соцмережах
 * його кидають першим коментарем), з міткою джерела.
 */
export async function weeklyDigest(deps: AppDeps, now = new Date()): Promise<WeeklyDigestDto> {
  const base = deps.env.PUBLIC_BASE_URL.replace(/\/+$/, '');
  const d = await digestGames(deps, now);
  const lines = [`Відкриті ігри на тиждень (${digestRange(d)})`, ''];
  if (d.cards.length === 0) {
    lines.push('Цього тижня відкритих ігор поки немає. Оголосіть свою — це безкоштовно.', '');
  } else {
    for (const g of d.cards) {
      lines.push(
        gameLine(g, d.beginners.has(g.id)),
        `${base}/games/${g.id}?utm_source=${SOURCE}`,
        '',
      );
    }
  }
  lines.push(`Усі ігри: ${base}/games?utm_source=${SOURCE}`);
  return {
    from: d.from.toISOString(),
    to: d.to.toISOString(),
    count: d.cards.length,
    text: lines.join('\n'),
    games: d.cards.map((g) => ({ id: g.id, title: g.title })),
  };
}

/** `/api/admin/digest` — дайджест тижня для адміна й власника. */
export function adminDigestRouter(deps: AppDeps): Router {
  const router = Router();
  router.get('/', requireAuth(deps), requireActive, requireStaff('admin'), async (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const [digest, autopost] = await Promise.all([weeklyDigest(deps), channelDigestStatus(deps)]);
    res.json({ ...digest, autopost } satisfies WeeklyDigestDto);
  });
  // Картинка до тексту (1080×1350, «Дошка оголошень»): ті самі ігри, до п'яти на картинці.
  router.get(
    '/image.png',
    requireAuth(deps),
    requireActive,
    requireStaff('admin'),
    async (_req, res) => {
      const d = await digestGames(deps);
      const host = new URL(deps.env.PUBLIC_BASE_URL).host;
      res.setHeader('Cache-Control', 'no-store');
      res.type('png').send(renderPng(digestSvg(d, host)));
    },
  );
  return router;
}
