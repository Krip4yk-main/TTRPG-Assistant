import { and, asc, count, eq, gte, inArray, isNull, lt, lte, or, sql } from 'drizzle-orm';
import {
  PARTNER_EVENTS_MAX,
  POSTER_POST_DAYS,
  TELEGRAM_TEXT_MAX,
  channelDigestFailedSchema,
  channelDigestSentSchema,
  localDate,
  partnerEventInputSchema,
  type ChannelDigestItem,
  type ChannelTextLink,
  type OwnerPosterDto,
  type PartnerEventDto,
  type PosterDto,
  type PosterItemDto,
  type PosterPostDto,
} from '@nri/shared';
import type { AppDeps } from '../app.js';
import type { Tx } from '../applications/applications.rules.js';
import type { Db } from '../db/client.js';
import { partnerEvents, partners, partnerships, posterPosts } from '../db/schema/index.js';
import { isDuplicateKey } from '../db/errors.js';
import { AppError } from '../http/errors.js';
import { logger } from '../lib/logger.js';
import { writeLog } from '../moderation/log.js';
import { ownedClub } from './clubs.service.js';
import { publicSchedule } from './club-events.service.js';
import { posterConventions } from './conventions.service.js';
import { assertEditor, liveWhere, PARTNERS_TZ } from './partners.service.js';

type DbLike = Db | Tx;
type EventRow = typeof partnerEvents.$inferSelect;

/** Лок видачі боту, спроби й пауза між ними — як у щотижневої добірки. */
const LOCK_MS = 4 * 60_000;
const MAX_ATTEMPTS = 5;
const RETRY_MS = 5 * 60_000;
const TITLE_MAX = 80;

const today = (now: Date) => localDate(now, PARTNERS_TZ);
/** Час `HH:MM` за Києвом. */
const nowTime = (now: Date) =>
  new Intl.DateTimeFormat('en-GB', {
    timeZone: PARTNERS_TZ,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(now);
const pad = (n: number) => String(n).padStart(2, '0');
const addDays = (date: string, n: number): string => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
/** Понеділок тижня дати `date` (`YYYY-MM-DD`). */
const mondayOf = (date: string): string => {
  const d = new Date(`${date}T00:00:00Z`);
  const shift = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - shift);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
};

const toDto = (e: EventRow): PartnerEventDto => ({
  id: e.id,
  title: e.title,
  description: e.description,
  date: e.date,
  startTime: e.startTime,
  place: e.place,
  url: e.url,
});

/**
 * Партнери з живою «Афішею» → останній день співпраці (`null` — без кінця): події після нього
 * не показуємо.
 */
async function livePosterLimits(db: DbLike, now: Date): Promise<Map<number, string | null>> {
  const rows = await db
    .select({ id: partnerships.partnerId, endsOn: partnerships.endsOn })
    .from(partnerships)
    .where(liveWhere('poster', today(now)));
  const out = new Map<number, string | null>();
  for (const r of rows) {
    const prev = out.get(r.id);
    if (prev === undefined) out.set(r.id, r.endsOn);
    else if (prev !== null) out.set(r.id, r.endsOn === null || r.endsOn > prev ? r.endsOn : prev);
  }
  return out;
}

/** `GET /api/clubs/:id/poster` (власник): чи діє «Афіша» й майбутні події партнера. */
export async function getOwnerPoster(
  deps: Pick<AppDeps, 'db'>,
  userId: number,
  partnerId: number,
  now: Date = new Date(),
): Promise<OwnerPosterDto> {
  await ownedClub(deps.db, partnerId, userId);
  const live = (await livePosterLimits(deps.db, now)).has(partnerId);
  const rows = await deps.db
    .select()
    .from(partnerEvents)
    .where(and(eq(partnerEvents.partnerId, partnerId), gte(partnerEvents.date, today(now))))
    .orderBy(asc(partnerEvents.date), asc(partnerEvents.startTime), asc(partnerEvents.id));
  return { live, items: rows.map(toDto) };
}

/** `POST /api/clubs/:id/poster` (власник): нова подія — лише поки «Афіша» діє, від сьогодні. */
export async function addPartnerEvent(
  deps: Pick<AppDeps, 'db'>,
  userId: number,
  partnerId: number,
  body: unknown,
  now: Date = new Date(),
): Promise<OwnerPosterDto> {
  const input = partnerEventInputSchema.parse(body ?? {});
  const t = today(now);
  if (input.date < t) throw new AppError(400, 'VALIDATION', { reason: 'date_past' });
  await deps.db.transaction(async (tx) => {
    // Блокуємо партнера: дві одночасні вставки не обійдуть межу кількості.
    await tx
      .select({ id: partners.id })
      .from(partners)
      .where(eq(partners.id, partnerId))
      .for('update');
    await ownedClub(tx, partnerId, userId);
    const limit = (await livePosterLimits(tx, now)).get(partnerId);
    if (limit === undefined) throw new AppError(400, 'VALIDATION', { reason: 'poster_not_live' });
    if (limit !== null && input.date > limit)
      throw new AppError(400, 'VALIDATION', { reason: 'after_partnership' });
    const [c] = await tx
      .select({ n: count() })
      .from(partnerEvents)
      .where(and(eq(partnerEvents.partnerId, partnerId), gte(partnerEvents.date, t)));
    if ((c?.n ?? 0) >= PARTNER_EVENTS_MAX)
      throw new AppError(400, 'VALIDATION', { reason: 'too_many' });
    await tx.insert(partnerEvents).values({ partnerId, ...input });
  });
  return getOwnerPoster(deps, userId, partnerId, now);
}

/** `DELETE /api/clubs/:id/poster/:eventId` (власник). */
export async function deletePartnerEvent(
  deps: Pick<AppDeps, 'db'>,
  userId: number,
  partnerId: number,
  eventId: number,
  now: Date = new Date(),
): Promise<OwnerPosterDto> {
  await ownedClub(deps.db, partnerId, userId);
  const [r] = await deps.db
    .delete(partnerEvents)
    .where(and(eq(partnerEvents.id, eventId), eq(partnerEvents.partnerId, partnerId)));
  if (r.affectedRows === 0) throw new AppError(404, 'NOT_FOUND');
  return getOwnerPoster(deps, userId, partnerId, now);
}

/** Події партнерів із живою «Афішею» з `from` по `to` включно (і не після кінця співпраці). */
async function partnerEventItems(
  db: DbLike,
  now: Date,
  from: string,
  to: string | null,
): Promise<PosterItemDto[]> {
  const limits = await livePosterLimits(db, now);
  if (limits.size === 0) return [];
  const rows = await db
    .select({ e: partnerEvents, name: partners.name, city: partners.city })
    .from(partnerEvents)
    .innerJoin(partners, eq(partners.id, partnerEvents.partnerId))
    .where(
      and(
        inArray(partnerEvents.partnerId, [...limits.keys()]),
        gte(partnerEvents.date, from),
        to === null ? undefined : lte(partnerEvents.date, to),
      ),
    );
  const t = today(now);
  const time = nowTime(now);
  return rows
    .filter((r) => {
      // Сьогоднішня подія, що вже почалася, — у минулому (як дати ігротек).
      if (r.e.date === t && r.e.startTime <= time) return false;
      const limit = limits.get(r.e.partnerId);
      return limit === null || (limit !== undefined && r.e.date <= limit);
    })
    .map((r) => ({
      kind: 'partner_event' as const,
      id: r.e.id,
      date: r.e.date,
      startTime: r.e.startTime,
      durationMinutes: null,
      title: r.e.title,
      description: r.e.description,
      place: r.e.place,
      url: r.e.url,
      partner: { id: r.e.partnerId, name: r.name, city: r.city },
    }));
}

const byWhen = (a: PosterItemDto, b: PosterItemDto) =>
  (a.date + a.startTime).localeCompare(b.date + b.startTime) || a.title.localeCompare(b.title);

/** Усі пункти афіші з `from` по `to`: події партнерів і дати ігротек клубів. */
async function posterItems(
  deps: Pick<AppDeps, 'db'>,
  now: Date,
  to: string | null,
): Promise<PosterItemDto[]> {
  const from = today(now);
  const [events, schedule, convs] = await Promise.all([
    partnerEventItems(deps.db, now, from, to),
    publicSchedule(deps, now),
    posterConventions(deps.db, now, to),
  ]);
  // Конвент, що вже йде, стоїть на сьогоднішній даті.
  const conventions: PosterItemDto[] = convs.map((c) => ({
    kind: 'convention' as const,
    id: c.id,
    date: c.startsOn < from ? from : c.startsOn,
    startTime: '',
    endsOn: c.endsOn,
    durationMinutes: null,
    title: c.title,
    description: c.description,
    place: [c.city, c.address].filter(Boolean).join(', '),
    url: null,
    partner: { id: c.partnerId, name: c.partnerName, city: c.partnerCity },
  }));
  const open: PosterItemDto[] = schedule.items
    .filter((d) => to === null || d.date <= to)
    .map((d) => ({
      kind: 'open_event' as const,
      id: d.eventId,
      date: d.date,
      startTime: d.startTime,
      durationMinutes: d.durationMinutes,
      title: d.title,
      description: d.description,
      place: d.place,
      url: null,
      partner: d.club,
    }));
  return [...events, ...open, ...conventions].sort(byWhen);
}

/** Пункти афіші одного партнера на `days` днів наперед (віджет, План 89). */
export async function partnerScheduleItems(
  deps: Pick<AppDeps, 'db'>,
  partnerId: number,
  days: number,
  now: Date = new Date(),
): Promise<PosterItemDto[]> {
  const items = await posterItems(deps, now, addDays(today(now), days - 1));
  return items.filter((i) => i.partner.id === partnerId);
}

/** `GET /api/poster` (публічно): майбутні події партнерів і ігротеки клубів, за часом. */
export async function publicPoster(
  deps: Pick<AppDeps, 'db'>,
  now: Date = new Date(),
): Promise<PosterDto> {
  return { items: await posterItems(deps, now, null) };
}

/** Один рядок без керівних і невидимих символів, не довший за `max`. */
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

const dayLabel = (date: string) =>
  new Intl.DateTimeFormat('uk-UA', {
    timeZone: 'UTC',
    weekday: 'short',
    day: 'numeric',
    month: 'long',
  }).format(new Date(`${date}T00:00:00Z`));

/**
 * Текст допису тижня: заголовок «Афіша партнерів», пункти (дата, час, назва — посилання на
 * сайт, партнер і місто) і «Уся афіша». Для не-https сайту (локально) — видимими адресами.
 * Не довший за 4096 знаків; що не вмістилося — «і ще N — на сайті».
 */
export function posterPostText(
  items: PosterItemDto[],
  base: string,
): { text: string; entities: ChannelTextLink[] } {
  const linked = base.startsWith('https://');
  const all = `${base}/poster?utm_source=tg_poster`;
  const tail = linked ? 'Уся афіша — на сайті' : `Уся афіша: ${all}`;
  let text = 'Афіша партнерів на тиждень\n\n';
  const entities: ChannelTextLink[] = [];
  let shown = 0;
  for (const it of items) {
    // Назва лише з невидимих символів — не порожнє посилання (Telegram відхилив би допис).
    const title = line(it.title, TITLE_MAX) || 'Подія';
    const url =
      it.kind === 'open_event'
        ? `${base}/events/${it.id}/${it.date}?utm_source=tg_poster`
        : it.kind === 'convention'
          ? `${base}/conventions/${it.id}?utm_source=tg_poster`
          : `${base}/poster?utm_source=tg_poster`;
    const who = [line(it.partner.name, 60), it.partner.city ? line(it.partner.city, 40) : null]
      .filter(Boolean)
      .join(', ');
    const when =
      it.kind === 'convention'
        ? it.endsOn && it.endsOn !== it.date
          ? `${dayLabel(it.date)} – ${dayLabel(it.endsOn)}, конвент`
          : `${dayLabel(it.date)}, конвент`
        : `${dayLabel(it.date)}, ${it.startTime}`;
    const head = `• ${when} — `;
    const row = linked ? `${head}${title} (${who})\n` : `${head}${title} (${who})\n${url}\n`;
    const more = `\nі ще ${items.length - shown - 1} — на сайті\n`;
    if (text.length + row.length + more.length + tail.length + 2 > TELEGRAM_TEXT_MAX) break;
    if (linked)
      entities.push({
        type: 'text_link',
        offset: text.length + head.length,
        length: title.length,
        url,
      });
    text += row;
    shown += 1;
  }
  if (shown < items.length) text += `\nі ще ${items.length - shown} — на сайті\n`;
  text += '\n';
  if (linked)
    entities.push({ type: 'text_link', offset: text.length, length: tail.length, url: all });
  text += tail;
  return { text, entities };
}

const channelOf = (deps: Pick<AppDeps, 'env'>) => deps.env.TELEGRAM_GAMES_CHANNEL_ID || null;
const baseOf = (deps: Pick<AppDeps, 'env'>) => deps.env.PUBLIC_BASE_URL.replace(/\/+$/, '');

async function weekItems(deps: Pick<AppDeps, 'db'>, now: Date) {
  return posterItems(deps, now, addDays(today(now), POSTER_POST_DAYS - 1));
}

/** `GET /api/admin/poster-post` (адмін+): текст допису на найближчі 7 днів і його стан. */
export async function getPosterPost(
  deps: Pick<AppDeps, 'db' | 'env'>,
  actorId: number,
  now: Date = new Date(),
): Promise<PosterPostDto> {
  await assertEditor(deps.db, actorId);
  const week = mondayOf(today(now));
  const items = await weekItems(deps, now);
  const [row] = await deps.db.select().from(posterPosts).where(eq(posterPosts.week, week));
  return {
    channel: channelOf(deps) !== null,
    week,
    count: items.length,
    text: items.length ? posterPostText(items, baseOf(deps)).text : '',
    state: row?.state ?? null,
    postedAt: row?.postedAt?.toISOString() ?? null,
  };
}

/**
 * `POST /api/admin/poster-post` (адмін+): «Опублікувати» — допис тижня в чергу боту. Уже в
 * каналі чи чекає — нічого (409); не вдалося — ставимо знову. Текст рахується при видачі боту.
 */
export async function requestPosterPost(
  deps: Pick<AppDeps, 'db' | 'env'>,
  actorId: number,
  now: Date = new Date(),
): Promise<PosterPostDto> {
  const chatId = channelOf(deps);
  if (chatId === null) throw new AppError(400, 'VALIDATION', { reason: 'no_channel' });
  const items = await weekItems(deps, now);
  if (items.length === 0) throw new AppError(400, 'VALIDATION', { reason: 'empty' });
  const week = mondayOf(today(now));
  try {
    await deps.db.transaction(async (tx) => {
      await assertEditor(tx, actorId);
      const [row] = await tx
        .select()
        .from(posterPosts)
        .where(eq(posterPosts.week, week))
        .for('update');
      if (row && row.state !== 'failed')
        throw new AppError(400, 'VALIDATION', { reason: 'already_requested' });
      const fresh = {
        state: 'pending' as const,
        chatId,
        attempts: 0,
        nextTryAt: now,
        lockedUntil: null,
        lastError: null,
        approvedBy: actorId,
      };
      if (row) await tx.update(posterPosts).set(fresh).where(eq(posterPosts.week, week));
      else await tx.insert(posterPosts).values({ week, ...fresh });
      await writeLog(tx, {
        actorId,
        action: 'poster.publish',
        targetType: 'poster_post',
        targetId: Number(week.replaceAll('-', '')),
        meta: { week, count: items.length },
      });
    });
  } catch (err) {
    // Два адміністратори натиснули разом: другий бачить «уже в черзі», не 500.
    if (isDuplicateKey(err)) throw new AppError(400, 'VALIDATION', { reason: 'already_requested' });
    throw err;
  }
  return getPosterPost(deps, actorId, now);
}

/**
 * Видача боту: допис цього тижня, що чекає, з локом. Застарілий тиждень — `failed`. Подій уже
 * немає — `failed` («порожньо»).
 */
export async function claimPosterPost(
  deps: Pick<AppDeps, 'db' | 'env'>,
  now: Date = new Date(),
): Promise<ChannelDigestItem | null> {
  if (channelOf(deps) === null) return null;
  const week = mondayOf(today(now));
  await deps.db
    .update(posterPosts)
    .set({ state: 'failed', lastError: 'stale', lockedUntil: null })
    .where(and(eq(posterPosts.state, 'pending'), lt(posterPosts.week, week)));
  const [r] = await deps.db
    .update(posterPosts)
    .set({
      lockedUntil: new Date(now.getTime() + LOCK_MS),
      attempts: sql`${posterPosts.attempts} + 1`,
    })
    .where(
      and(
        eq(posterPosts.week, week),
        eq(posterPosts.state, 'pending'),
        lte(posterPosts.nextTryAt, now),
        or(isNull(posterPosts.lockedUntil), lt(posterPosts.lockedUntil, now)),
      ),
    );
  if (r.affectedRows === 0) return null;
  const [row] = await deps.db.select().from(posterPosts).where(eq(posterPosts.week, week));
  const items = await weekItems(deps, now);
  if (!row || items.length === 0) {
    await deps.db
      .update(posterPosts)
      .set({ state: 'failed', lastError: 'empty', lockedUntil: null })
      .where(eq(posterPosts.week, week));
    return null;
  }
  const { text, entities } = posterPostText(items, baseOf(deps));
  return {
    week,
    chatId: row.chatId ?? channelOf(deps)!,
    caption: text,
    ...(entities.length ? { entities } : {}),
  };
}

const pending = (week: string) => and(eq(posterPosts.week, week), eq(posterPosts.state, 'pending'));

/** Звіт бота: допис у каналі. */
export async function markPosterPostSent(
  deps: Pick<AppDeps, 'db'>,
  week: string,
  body: unknown,
  now: Date = new Date(),
): Promise<void> {
  const { messageId } = channelDigestSentSchema.parse(body);
  const [r] = await deps.db
    .update(posterPosts)
    .set({ state: 'posted', messageId, postedAt: now, lockedUntil: null, lastError: null })
    .where(pending(week));
  if (r.affectedRows === 0) throw new AppError(404, 'NOT_FOUND');
}

/** Невдача: неясна відповідь, остаточна помилка чи вичерпані спроби — `failed`, інакше повтор. */
export async function markPosterPostFailed(
  deps: Pick<AppDeps, 'db'>,
  week: string,
  body: unknown,
  now: Date = new Date(),
): Promise<void> {
  const f = channelDigestFailedSchema.parse(body);
  const [row] = await deps.db.select().from(posterPosts).where(pending(week));
  if (!row) throw new AppError(404, 'NOT_FOUND');
  const stop = f.uncertain === true || !f.retryable || row.attempts >= MAX_ATTEMPTS;
  const wait = Math.max(RETRY_MS * row.attempts, (f.retryAfterSec ?? 0) * 1000);
  await deps.db
    .update(posterPosts)
    .set({
      ...(stop ? { state: 'failed' as const } : { nextTryAt: new Date(now.getTime() + wait) }),
      lockedUntil: null,
      lastError: (f.uncertain ? 'uncertain: ' : '') + (f.error ?? 'error').slice(0, 200),
    })
    .where(pending(week));
  if (stop)
    logger.warn(`poster post ${week}: not posted (${f.uncertain ? 'uncertain' : 'failed'})`);
}
