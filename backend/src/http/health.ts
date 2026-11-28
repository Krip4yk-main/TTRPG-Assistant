import { createHash, timingSafeEqual } from 'node:crypto';
import { Router, type Request } from 'express';
import { sql } from 'drizzle-orm';
import type { AppDeps } from '../app.js';
import { WORKER_PROGRESS_KEY, isProgressFresh } from '../jobs/liveness.js';
import { logger } from '../lib/logger.js';
import { buildHealthSnapshot, type InternalResults } from '../health/snapshot.js';
import type { CheckResult } from '../health/model.js';
import { AppError } from './errors.js';

/** Ліміт кожної перевірки. */
export const HEALTH_CHECK_TIMEOUT_MS = 1000;
/**
 * Скільки живе готовий результат `/api/health` (і успішний, і невдалий): часті опитування
 * моніторингу не б'ють щоразу по БД і Redis, а збій видно не пізніше ніж за цей час.
 */
export const HEALTH_CACHE_TTL_MS = 2000;

type Status = 'ok' | 'down' | 'stale';
type Readiness = { ok: boolean; db: Status; redis: Status; worker: Status };
type Probe = { readiness: Readiness; internal: InternalResults };

/** Виконує перевірку з таймаутом; будь-яка помилка чи прострочення → fallback. */
async function guarded(
  name: string,
  check: () => Promise<Status>,
  fallback: Status,
): Promise<CheckResult & { status: Status }> {
  let timer: NodeJS.Timeout | undefined;
  const started = Date.now();
  const latency = () => Math.max(0, Date.now() - started);
  try {
    return await Promise.race([
      check().then((status) => ({
        status,
        latencyMs: latency(),
        message: status === 'stale' ? 'job loop not progressing' : status === 'ok' ? null : 'error',
      })),
      new Promise<CheckResult & { status: Status }>((resolve) => {
        timer = setTimeout(() => {
          logger.error({ check: name }, `health: ${name} timed out`);
          resolve({ status: fallback, latencyMs: null, message: 'timeout' });
        }, HEALTH_CHECK_TIMEOUT_MS);
      }),
    ]);
  } catch (err) {
    logger.error(
      { check: name, error: err instanceof Error ? err.message : 'error' },
      `health: ${name} failed`,
    );
    return { status: fallback, latencyMs: latency(), message: 'error' };
  } finally {
    clearTimeout(timer);
  }
}

/** Порівняння токена за сталий час (sha256 вирівнює довжини — довжина секрету не витікає). */
function tokenMatches(req: Request, expected: string): boolean {
  const header = req.get('authorization') ?? '';
  const m = /^Bearer[ ]+(\S+)\s*$/i.exec(header);
  const given = createHash('sha256')
    .update(m?.[1] ?? '')
    .digest();
  const want = createHash('sha256').update(expected).digest();
  return timingSafeEqual(given, want) && m !== null;
}

export function healthRouter({ db, redis, env }: Pick<AppDeps, 'db' | 'redis' | 'env'>): Router {
  const router = Router();

  // Процес живий; без звернень до БД/Redis (docker healthcheck).
  router.get('/api/health/live', (_req, res) => {
    res.json({ ok: true });
  });

  async function probe(): Promise<Probe> {
    const [mysql, redisRes, worker] = await Promise.all([
      guarded('db', async () => (await db.execute(sql`SELECT 1`), 'ok'), 'down'),
      guarded('redis', async () => ((await redis.ping()) === 'PONG' ? 'ok' : 'down'), 'down'),
      guarded(
        'worker',
        // Судимо за просуванням циклу задач, а не за heartbeat: завислий цикл → stale.
        async () => (isProgressFresh(await redis.get(WORKER_PROGRESS_KEY)) ? 'ok' : 'stale'),
        'down',
      ),
    ]);
    const ok = mysql.status === 'ok' && redisRes.status === 'ok' && worker.status === 'ok';
    return {
      readiness: { ok, db: mysql.status, redis: redisRes.status, worker: worker.status },
      internal: { mysql, redis: redisRes, worker },
    };
  }

  const allDown = (): Probe => {
    const down: CheckResult = { status: 'down', latencyMs: null, message: 'error' };
    return {
      readiness: { ok: false, db: 'down', redis: 'down', worker: 'down' },
      internal: { mysql: down, redis: down, worker: down },
    };
  };

  // Single-flight: одночасні запити чекають ту саму перевірку; готовий результат — на TTL
  // від моменту завершення перевірки (`guarded` не відхиляється, а `.catch` нижче — запобіжник, тож проміс завжди успішний).
  let cached: { result: Probe; until: number } | null = null;
  let inFlight: Promise<Probe> | null = null;
  function readiness(): Promise<Probe> {
    if (cached && Date.now() < cached.until) return Promise.resolve(cached.result);
    inFlight ??= probe()
      // Запобіжник: якщо щось у перевірці все ж відхилиться — «усе недоступне», а не 500.
      .catch(allDown)
      .then((result) => {
        cached = { result, until: Date.now() + HEALTH_CACHE_TTL_MS };
        return result;
      })
      .finally(() => {
        inFlight = null;
      });
    return inFlight;
  }

  router.get('/api/health', async (_req, res) => {
    const { readiness: result } = await readiness();
    res.status(result.ok ? 200 : 503).json(result);
  });

  // Повний стан сервісів (План 25). Без HEALTH_TOKEN маршруту немає (404 загального обробника);
  // з ним — 401 без/з хибним токеном, а авторизований запит — завжди 200 (стан — у тілі).
  // Сторонні сервіси тут не перевіряються: лише знімок опитувача з Redis.
  const token = env.HEALTH_TOKEN;
  if (token) {
    router.get('/api/health/services', async (req, res, next) => {
      res.setHeader('Cache-Control', 'no-store');
      if (!tokenMatches(req, token)) {
        res.setHeader('WWW-Authenticate', 'Bearer');
        next(new AppError(401, 'UNAUTHENTICATED'));
        return;
      }
      const { internal } = await readiness();
      res.json(await buildHealthSnapshot({ env, redis }, internal));
    });
  }

  return router;
}
