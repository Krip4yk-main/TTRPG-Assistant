import { randomBytes } from 'node:crypto';
import { and, eq, gte, inArray, sql, sum } from 'drizzle-orm';
import {
  WIDGET_DAYS,
  WIDGET_ITEMS_MAX,
  WIDGET_KEY_RE,
  localDate,
  widgetSettingsSchema,
  type OwnerWidgetDto,
  type WidgetDto,
} from '@nri/shared';
import type { AppDeps } from '../app.js';
import type { Tx } from '../applications/applications.rules.js';
import type { Db } from '../db/client.js';
import { partnerWidgetViews, partnerWidgets, partners, partnerships } from '../db/schema/index.js';
import { AppError } from '../http/errors.js';
import { ownedClub } from './clubs.service.js';
import { liveWhere, PARTNERS_TZ } from './partners.service.js';
import { partnerScheduleItems } from './poster.service.js';

type DbLike = Db | Tx;

const today = (now: Date) => localDate(now, PARTNERS_TZ);
const daysAgo = (now: Date, n: number) =>
  localDate(new Date(now.getTime() - n * 86_400_000), PARTNERS_TZ);
const newKey = () => randomBytes(16).toString('hex');

async function isWidgetLive(db: DbLike, partnerId: number, now: Date): Promise<boolean> {
  const [row] = await db
    .select({ id: partnerships.id })
    .from(partnerships)
    .where(and(eq(partnerships.partnerId, partnerId), liveWhere('widget', today(now))))
    .limit(1);
  return !!row;
}

/** Покази за останні `days` днів (сьогодні включно) для кожного з партнерів. */
export async function widgetViewsOf(
  db: DbLike,
  partnerIds: number[],
  days: number,
  now: Date = new Date(),
): Promise<Map<number, number>> {
  if (partnerIds.length === 0) return new Map();
  const rows = await db
    .select({ id: partnerWidgetViews.partnerId, n: sum(partnerWidgetViews.views) })
    .from(partnerWidgetViews)
    .where(
      and(
        inArray(partnerWidgetViews.partnerId, partnerIds),
        gte(partnerWidgetViews.day, daysAgo(now, days - 1)),
      ),
    )
    .groupBy(partnerWidgetViews.partnerId);
  return new Map(rows.map((r) => [r.id, Number(r.n ?? 0)]));
}

/** Для адмінки: покази віджета за 30 днів; `null` — віджета немає. */
export async function adminWidgetViews(
  db: DbLike,
  partnerIds: number[],
  now: Date = new Date(),
): Promise<Map<number, number | null>> {
  if (partnerIds.length === 0) return new Map();
  const widgets = await db
    .select({ id: partnerWidgets.partnerId })
    .from(partnerWidgets)
    .where(inArray(partnerWidgets.partnerId, partnerIds));
  const views = await widgetViewsOf(db, partnerIds, 30, now);
  const has = new Set(widgets.map((w) => w.id));
  return new Map(partnerIds.map((id) => [id, has.has(id) ? (views.get(id) ?? 0) : null]));
}

/** `GET /api/clubs/:id/widget` (власник). */
export async function getOwnerWidget(
  deps: Pick<AppDeps, 'db'>,
  userId: number,
  partnerId: number,
  now: Date = new Date(),
): Promise<OwnerWidgetDto> {
  await ownedClub(deps.db, partnerId, userId);
  const [w] = await deps.db
    .select()
    .from(partnerWidgets)
    .where(eq(partnerWidgets.partnerId, partnerId));
  const [last7, last30] = await Promise.all([
    widgetViewsOf(deps.db, [partnerId], 7, now),
    widgetViewsOf(deps.db, [partnerId], 30, now),
  ]);
  return {
    live: await isWidgetLive(deps.db, partnerId, now),
    widget: w ? { key: w.widgetKey, theme: w.theme, accent: w.accent } : null,
    views: { last7: last7.get(partnerId) ?? 0, last30: last30.get(partnerId) ?? 0 },
  };
}

/** `PUT /api/clubs/:id/widget` (власник, лише поки «Віджет» діє): вигляд; перше — і ключ. */
export async function saveWidget(
  deps: Pick<AppDeps, 'db'>,
  userId: number,
  partnerId: number,
  body: unknown,
  now: Date = new Date(),
): Promise<OwnerWidgetDto> {
  const input = widgetSettingsSchema.parse(body ?? {});
  await ownedClub(deps.db, partnerId, userId);
  if (!(await isWidgetLive(deps.db, partnerId, now)))
    throw new AppError(400, 'VALIDATION', { reason: 'widget_not_live' });
  await deps.db
    .insert(partnerWidgets)
    .values({ partnerId, widgetKey: newKey(), ...input })
    .onDuplicateKeyUpdate({
      set: { theme: input.theme, ...(input.accent ? { accent: input.accent } : {}) },
    });
  return getOwnerWidget(deps, userId, partnerId, now);
}

/** `POST /api/clubs/:id/widget/key` (власник): новий ключ — старий код на сайті перестає діяти. */
export async function rotateWidgetKey(
  deps: Pick<AppDeps, 'db'>,
  userId: number,
  partnerId: number,
  now: Date = new Date(),
): Promise<OwnerWidgetDto> {
  await ownedClub(deps.db, partnerId, userId);
  const [r] = await deps.db
    .update(partnerWidgets)
    .set({ widgetKey: newKey() })
    .where(eq(partnerWidgets.partnerId, partnerId));
  if (r.affectedRows === 0) throw new AppError(404, 'NOT_FOUND');
  return getOwnerWidget(deps, userId, partnerId, now);
}

/**
 * `GET /api/widget/:key` (публічно): найближчі пункти партнера. Невідомий ключ чи співпраця
 * «Віджет» не діє — `null` (404). `count` — рахувати показ (не боти й не HEAD).
 */
export async function publicWidget(
  deps: Pick<AppDeps, 'db' | 'env'>,
  key: string,
  count: boolean,
  now: Date = new Date(),
): Promise<WidgetDto | null> {
  if (!WIDGET_KEY_RE.test(key)) return null;
  const [w] = await deps.db
    .select({ w: partnerWidgets, name: partners.name })
    .from(partnerWidgets)
    .innerJoin(partners, eq(partners.id, partnerWidgets.partnerId))
    .where(eq(partnerWidgets.widgetKey, key));
  if (!w || !(await isWidgetLive(deps.db, w.w.partnerId, now))) return null;
  if (count) {
    await deps.db
      .insert(partnerWidgetViews)
      .values({ partnerId: w.w.partnerId, day: today(now), views: 1 })
      .onDuplicateKeyUpdate({ set: { views: sql`${partnerWidgetViews.views} + 1` } });
  }
  const items = await partnerScheduleItems(deps, w.w.partnerId, WIDGET_DAYS, now);
  return {
    partner: { name: w.name },
    theme: w.w.theme,
    accent: w.w.accent,
    items: items.slice(0, WIDGET_ITEMS_MAX),
    siteUrl: deps.env.PUBLIC_BASE_URL.replace(/\/+$/, ''),
  };
}
