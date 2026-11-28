import { Router, type RequestHandler } from 'express';
import type { AppDeps } from '../app.js';
import { bearerToken, healthTokenMatches } from '../health/auth.js';
import { createInternalProbe, type InternalProbeResult } from '../health/internal-probe.js';
import { buildHealthSnapshot } from '../health/snapshot.js';
import { AppError } from './errors.js';

export { HEALTH_CACHE_TTL_MS, HEALTH_CHECK_TIMEOUT_MS } from '../health/internal-probe.js';

const INTERNAL_IDS = ['mysql', 'redis', 'worker'] as const;

/**
 * `/api/health/live`, `/api/health` і (з `HEALTH_TOKEN`) `/api/health/services`.
 * `authFailLimit` — ліміт невдалих спроб авторизації `/api/health/services` (лише 401 рахуються).
 */
export function healthRouter(
  deps: Pick<AppDeps, 'db' | 'redis' | 'env' | 'healthMonitor'>,
  authFailLimit?: RequestHandler,
): Router {
  const { env, redis } = deps;
  const router = Router();
  const probe = createInternalProbe(deps);

  // Процес живий; без звернень до БД/Redis (docker healthcheck).
  router.get('/api/health/live', (_req, res) => {
    res.json({ ok: true });
  });

  // Тригер позачергової перевірки (План 25): внутрішній стан змінився між двома власними
  // перевірками роутера (збій чи відновлення) — монітор змін одразу порівнює й розсилає.
  // `deps.healthMonitor` читаємо під час запиту: server.ts ставить його після створення застосунку.
  let last: InternalProbeResult['internal'] | null = null;
  async function read(): Promise<InternalProbeResult> {
    const res = await probe.read();
    if (res.fresh) {
      for (const id of INTERNAL_IDS) {
        const was = last?.[id].status ?? 'ok';
        if (res.internal[id].status !== was) void deps.healthMonitor?.trigger(id);
      }
      last = res.internal;
    }
    return res;
  }

  router.get('/api/health', async (_req, res) => {
    const { readiness } = await read();
    res.status(readiness.ok ? 200 : 503).json(readiness);
  });

  // Повний стан сервісів (План 25). Без HEALTH_TOKEN маршруту немає (404 загального обробника);
  // з ним — 401 без/з хибним токеном, а авторизований запит — завжди 200 (стан — у тілі).
  // Сторонні сервіси тут не перевіряються: лише знімок опитувача з Redis.
  const token = env.HEALTH_TOKEN;
  if (token) {
    const handlers: RequestHandler[] = authFailLimit ? [authFailLimit] : [];
    router.get('/api/health/services', ...handlers, async (req, res, next) => {
      res.setHeader('Cache-Control', 'no-store');
      if (!healthTokenMatches(bearerToken(req.get('authorization')), token)) {
        res.setHeader('WWW-Authenticate', 'Bearer');
        next(new AppError(401, 'UNAUTHENTICATED'));
        return;
      }
      const { internal } = await read();
      res.json(await buildHealthSnapshot({ env, redis }, internal));
    });
  }

  return router;
}
