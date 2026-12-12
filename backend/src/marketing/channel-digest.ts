import { and, desc, eq, isNull, lt, lte, or, sql } from 'drizzle-orm';
import {
  channelDigestFailedSchema,
  channelDigestSentSchema,
  type ChannelDigestItem,
  type ChannelTextLink,
  DEFAULT_TIMEZONE,
  TELEGRAM_CAPTION_MAX,
  toZoned,
  type WeeklyDigestDto,
} from '@nri/shared';
import type { AppDeps } from '../app.js';
import { channelDigests } from '../db/schema/index.js';
import { AppError } from '../http/errors.js';
import { logger } from '../lib/logger.js';
import { renderPng } from '../seo/og-image.js';
import { digestGames, digestRange, type DigestGames } from './digest.js';
import { digestSvg, gamesWord } from './digest-image.js';

type Deps = Pick<AppDeps, 'db' | 'env'> & Partial<AppDeps>;

export const CHANNEL_DIGEST_JOB = 'channel.digest';
export const CHANNEL_DIGEST_EVERY_MS = 15 * 60_000;
/** Понеділок, з 10:00 до 14:00 за Києвом: пізніше допис цього тижня вже не ставимо. */
export const CHANNEL_DIGEST_HOUR = 10;
const LAST_HOUR = 14;
/** Лок видачі боту (як у дописів ігор). */
const LOCK_MS = 4 * 60_000;
const MAX_ATTEMPTS = 5;
const RETRY_MS = 5 * 60_000;
/** Найбільше ігор у підписі (решта — «Усі ігри тижня»). */
export const CHANNEL_DIGEST_GAMES = 7;
const SOURCE = 'tg_digest';
const TITLE_MAX = 60;

export const channelDigestEnabled = (env: Deps['env']): boolean =>
  !!env.TELEGRAM_GAMES_CHANNEL_ID && env.TELEGRAM_CHANNEL_DIGEST !== 'off';

const pad = (n: number) => String(n).padStart(2, '0');

/** Понеділок тижня мити `at` за Києвом (`YYYY-MM-DD`) і чи зараз вікно публікації. */
export function digestSlot(at: Date): { week: string; due: boolean } {
  const z = toZoned(at, DEFAULT_TIMEZONE);
  const monday = new Date(Date.UTC(z.year, z.month - 1, z.day - z.weekday));
  const week = `${monday.getUTCFullYear()}-${pad(monday.getUTCMonth() + 1)}-${pad(monday.getUTCDate())}`;
  return { week, due: z.weekday === 0 && z.hour >= CHANNEL_DIGEST_HOUR && z.hour < LAST_HOUR };
}

/** Один рядок без керівних і невидимих символів, не довший за `max` символів. */
function line(s: string, max: number): string {
  const one = s
    .replace(/\p{Cf}/gu, '')
    .replace(/\p{Cc}/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const chars = [...one];
  return chars.length > max
    ? `${chars
        .slice(0, max - 1)
        .join('')
        .trimEnd()}…`
    : one;
}

/** «пн, 14 грудня, 19:00» за Києвом (пояс гри в підписі не пишемо — він на сайті). */
const shortWhen = (iso: string) => {
  const d = new Date(iso);
  const day = new Intl.DateTimeFormat('uk-UA', {
    timeZone: DEFAULT_TIMEZONE,
    weekday: 'short',
    day: 'numeric',
    month: 'long',
  }).format(d);
  const time = new Intl.DateTimeFormat('uk-UA', {
    timeZone: DEFAULT_TIMEZONE,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(d);
  return `${day}, ${time}`;
};

/**
 * Підпис до картинки добірки: заголовок, до `CHANNEL_DIGEST_GAMES` ігор (назва — посилання) і
 * «Усі ігри тижня». Для не-https сайту (локально) посилання — видимими адресами. Не довший за 1024.
 */
export function digestCaption(
  d: Pick<DigestGames, 'from' | 'to' | 'cards'>,
  base: string,
): { caption: string; entities: ChannelTextLink[] } {
  const linked = base.startsWith('https://');
  const all = `${base}/games?utm_source=${SOURCE}`;
  const n = d.cards.length;
  const tailText = linked
    ? `Усі ${n} ${gamesWord(n)} тижня й заявки — на сайті`
    : `Усі ігри тижня: ${all}`;
  let caption = `Відкриті ігри на тиждень (${digestRange(d)})\n\n`;
  const entities: ChannelTextLink[] = [];
  const room = TELEGRAM_CAPTION_MAX - tailText.length - 2;
  for (const g of d.cards.slice(0, CHANNEL_DIGEST_GAMES)) {
    const title = line(g.title, TITLE_MAX);
    const url = `${base}/games/${g.id}?utm_source=${SOURCE}`;
    const facts = [
      g.nextSessionAt ? shortWhen(g.nextSessionAt) : null,
      g.format === 'online' ? 'онлайн' : g.city ? line(g.city, 40) : 'наживо',
    ].filter(Boolean);
    const row = linked
      ? `• ${title} — ${facts.join(', ')}\n`
      : `• ${title} — ${facts.join(', ')}\n${url}\n`;
    if (caption.length + row.length > room) break;
    if (linked)
      entities.push({ type: 'text_link', offset: caption.length + 2, length: title.length, url });
    caption += row;
  }
  caption += '\n';
  if (linked)
    entities.push({ type: 'text_link', offset: caption.length, length: tailText.length, url: all });
  caption += tailText;
  return { caption, entities };
}

/**
 * Задача: у понеділок з 10:00 за Києвом ставить допис тижня в чергу, якщо є хоч одна гра (немає —
 * спробує на наступному запуску до 14:00). Повтор нічого не дублює (рядок на тиждень).
 */
export async function queueChannelDigest(deps: Deps, now = new Date()): Promise<boolean> {
  if (!channelDigestEnabled(deps.env)) return false;
  const { week, due } = digestSlot(now);
  if (!due) return false;
  const [have] = await deps.db
    .select({ week: channelDigests.week })
    .from(channelDigests)
    .where(eq(channelDigests.week, week));
  if (have) return false;
  const d = await digestGames(deps as AppDeps, now);
  if (d.cards.length === 0) return false;
  const [r] = await deps.db
    .insert(channelDigests)
    .ignore()
    .values({ week, chatId: deps.env.TELEGRAM_GAMES_CHANNEL_ID!, nextTryAt: now });
  return r.affectedRows > 0;
}

/**
 * Видача боту: допис цього тижня, що чекає, з локом. Застарілий (інший тиждень) — `failed`. Підпис
 * і картинка — з поточних ігор; ігор уже немає — допис не потрібен (`failed`, «порожньо»).
 */
export async function claimChannelDigest(
  deps: Deps,
  now = new Date(),
): Promise<ChannelDigestItem | null> {
  if (!channelDigestEnabled(deps.env)) return null;
  const { week } = digestSlot(now);
  await deps.db
    .update(channelDigests)
    .set({ state: 'failed', lastError: 'stale' })
    .where(and(eq(channelDigests.state, 'pending'), lt(channelDigests.week, week)));
  const lock = new Date(now.getTime() + LOCK_MS);
  const [r] = await deps.db
    .update(channelDigests)
    .set({ lockedUntil: lock, attempts: sql`${channelDigests.attempts} + 1` })
    .where(
      and(
        eq(channelDigests.week, week),
        eq(channelDigests.state, 'pending'),
        lte(channelDigests.nextTryAt, now),
        or(isNull(channelDigests.lockedUntil), lt(channelDigests.lockedUntil, now)),
      ),
    );
  if (r.affectedRows === 0) return null;
  const [row] = await deps.db.select().from(channelDigests).where(eq(channelDigests.week, week));
  const d = await digestGames(deps as AppDeps, now);
  if (!row || d.cards.length === 0) {
    await deps.db
      .update(channelDigests)
      .set({ state: 'failed', lastError: 'empty', lockedUntil: null })
      .where(eq(channelDigests.week, week));
    return null;
  }
  const base = deps.env.PUBLIC_BASE_URL.replace(/\/+$/, '');
  const { caption, entities } = digestCaption(d, base);
  const png = renderPng(digestSvg(d, new URL(base).host));
  return {
    week,
    chatId: row.chatId ?? deps.env.TELEGRAM_GAMES_CHANNEL_ID!,
    caption,
    ...(entities.length ? { entities } : {}),
    image: png.toString('base64'),
  };
}

const pending = (week: string) =>
  and(eq(channelDigests.week, week), eq(channelDigests.state, 'pending'));

export async function markChannelDigestSent(
  deps: Deps,
  week: string,
  body: unknown,
  now = new Date(),
) {
  const { messageId } = channelDigestSentSchema.parse(body);
  const [r] = await deps.db
    .update(channelDigests)
    .set({ state: 'posted', messageId, postedAt: now, lockedUntil: null, lastError: null })
    .where(pending(week));
  if (r.affectedRows === 0) throw new AppError(404, 'NOT_FOUND');
}

/** Невдача: неясна відповідь, остаточна помилка чи вичерпані спроби — `failed`, інакше повтор. */
export async function markChannelDigestFailed(
  deps: Deps,
  week: string,
  body: unknown,
  now = new Date(),
) {
  const f = channelDigestFailedSchema.parse(body);
  const [row] = await deps.db.select().from(channelDigests).where(pending(week));
  if (!row) throw new AppError(404, 'NOT_FOUND');
  const stop = f.uncertain === true || !f.retryable || row.attempts >= MAX_ATTEMPTS;
  const wait = Math.max(RETRY_MS * row.attempts, (f.retryAfterSec ?? 0) * 1000);
  await deps.db
    .update(channelDigests)
    .set({
      ...(stop ? { state: 'failed' as const } : { nextTryAt: new Date(now.getTime() + wait) }),
      lockedUntil: null,
      lastError: (f.uncertain ? 'uncertain: ' : '') + (f.error ?? 'error').slice(0, 200),
    })
    .where(pending(week));
  if (stop)
    logger.warn(`channel digest ${week}: not posted (${f.uncertain ? 'uncertain' : 'failed'})`);
}

/** Стан автопосту для вкладки «Дайджест». */
export async function channelDigestStatus(
  deps: Deps,
): Promise<NonNullable<WeeklyDigestDto['autopost']>> {
  const [last] = await deps.db
    .select()
    .from(channelDigests)
    .orderBy(desc(channelDigests.week))
    .limit(1);
  return {
    enabled: channelDigestEnabled(deps.env),
    last: last
      ? { week: last.week, state: last.state, postedAt: last.postedAt?.toISOString() ?? null }
      : null,
  };
}
