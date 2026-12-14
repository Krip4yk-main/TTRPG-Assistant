import { type Request, Router } from 'express';
import { gte, sql } from 'drizzle-orm';
import {
  DEFAULT_TIMEZONE,
  TRAFFIC_DAYS,
  TRAFFIC_HEADER,
  type TrafficCounts,
  type TrafficDto,
  type TrafficMetric,
  trafficSource,
  type TrafficSource,
  visitInputSchema,
} from '@nri/shared';
import { z } from 'zod';
import type { AppDeps } from '../app.js';
import { requireActive, requireAuth } from '../auth/session.middleware.js';
import { trafficStats } from '../db/schema/index.js';
import { logger } from '../lib/logger.js';
import { requireStaff } from '../moderation/permissions.js';

/** Роботи, що виконують JavaScript: їхні відкриття — не люди. */
const ROBOT = /bot|crawl|spider|lighthouse/i;

/** День за Києвом, `YYYY-MM-DD`. */
const kyivDay = (at: Date): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone: DEFAULT_TIMEZONE, dateStyle: 'short' }).format(at);

/** +1 до лічильника. Найкраща спроба: збій статистики не має зламати дію людини. */
async function bump(
  deps: Pick<AppDeps, 'db'>,
  source: TrafficSource,
  metric: TrafficMetric,
  now: Date,
): Promise<void> {
  try {
    await deps.db
      .insert(trafficStats)
      .values({ day: kyivDay(now), source, metric, n: 1 })
      .onDuplicateKeyUpdate({ set: { n: sql`${trafficStats.n} + 1` } });
  } catch (err) {
    logger.warn({ err }, '[traffic] counter failed');
  }
}

/** Адміністрація тестує сайт — її дії не рахуємо. */
const isStaff = (req: Request): boolean => !!req.user && req.user.role !== 'user';

/**
 * Дія (реєстрація, заявка, гра, опитування) — за джерелом із заголовка; без нього — `none`.
 * Викликати після успіху дії.
 */
export async function countAction(
  deps: Pick<AppDeps, 'db'>,
  req: Request,
  metric: Exclude<TrafficMetric, 'visit'>,
  now = new Date(),
): Promise<void> {
  if (isStaff(req)) return;
  await bump(deps, trafficSource(req.get(TRAFFIC_HEADER)) ?? 'none', metric, now);
}

/** `POST /api/visits` — відкриття сайту за посиланням із мітки чи соцмережі. Без входу. */
export function visitsRouter(deps: AppDeps): Router {
  const router = Router();
  router.post('/', async (req, res) => {
    const { source } = visitInputSchema.parse(req.body);
    if (!isStaff(req) && !ROBOT.test(req.get('user-agent') ?? '')) {
      await bump(deps, source, 'visit', new Date());
    }
    res.status(204).end();
  });
  return router;
}

const daysSchema = z
  .enum(TRAFFIC_DAYS.map(String) as [string, ...string[]])
  .default('7')
  .transform(Number);

const zero = (): TrafficCounts => ({ visit: 0, signup: 0, application: 0, game: 0, poll: 0 });
type SourceRow = { source: TrafficSource } & TrafficCounts;

/** Найбільше відкриттів — перші; «без мітки» — останнє. */
const bySize = (a: SourceRow, b: SourceRow): number =>
  Number(a.source === 'none') - Number(b.source === 'none') ||
  b.visit - a.visit ||
  a.source.localeCompare(b.source);

export async function trafficReport(
  deps: Pick<AppDeps, 'db'>,
  days: number,
  now = new Date(),
): Promise<TrafficDto> {
  const to = kyivDay(now);
  // Опівдні UTC: віднімання днів не зачіпає переходу на літній час.
  const from = new Date(Date.parse(`${to}T12:00:00Z`) - (days - 1) * 86_400_000)
    .toISOString()
    .slice(0, 10);
  const rows = await deps.db.select().from(trafficStats).where(gte(trafficStats.day, from));
  const total = new Map<TrafficSource, SourceRow>();
  const perDay = new Map<string, { sums: TrafficCounts; sources: Map<TrafficSource, SourceRow> }>();
  const add = (m: Map<TrafficSource, SourceRow>, r: (typeof rows)[number]) => {
    const row = m.get(r.source) ?? { source: r.source, ...zero() };
    row[r.metric] += r.n;
    m.set(r.source, row);
  };
  for (const r of rows) {
    add(total, r);
    const d = perDay.get(r.day) ?? { sums: zero(), sources: new Map() };
    d.sums[r.metric] += r.n;
    add(d.sources, r);
    perDay.set(r.day, d);
  }
  return {
    from,
    to,
    sources: [...total.values()].sort(bySize),
    days: [...perDay]
      .sort(([a], [b]) => b.localeCompare(a))
      .map(([day, d]) => ({ day, ...d.sums, sources: [...d.sources.values()].sort(bySize) })),
  };
}

/** `/api/admin/traffic` — звідки приходять люди; адмін і власник. */
export function adminTrafficRouter(deps: AppDeps): Router {
  const router = Router();
  router.get('/', requireAuth(deps), requireActive, requireStaff('admin'), async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(await trafficReport(deps, daysSchema.parse(req.query.days)));
  });
  return router;
}
