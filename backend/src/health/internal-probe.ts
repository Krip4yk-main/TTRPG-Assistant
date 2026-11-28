import { sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import type { Redis } from '../redis/client.js';
import { WORKER_PROGRESS_KEY, isProgressFresh } from '../jobs/liveness.js';
import { logger } from '../lib/logger.js';
import type { CheckResult } from './model.js';
import type { InternalResults } from './snapshot.js';

/** Ліміт кожної внутрішньої перевірки. */
export const HEALTH_CHECK_TIMEOUT_MS = 1000;
/**
 * Скільки живе готовий результат (і успішний, і невдалий): часті опитування моніторингу не б'ють
 * щоразу по БД і Redis, а збій видно не пізніше ніж за цей час.
 */
export const HEALTH_CACHE_TTL_MS = 2000;

export type ReadinessStatus = 'ok' | 'down' | 'stale';
export type Readiness = {
  ok: boolean;
  db: ReadinessStatus;
  redis: ReadinessStatus;
  worker: ReadinessStatus;
};
export type InternalProbeResult = { readiness: Readiness; internal: InternalResults };

export type InternalProbe = {
  /**
   * Результат з кешем `HEALTH_CACHE_TTL_MS` і single-flight: одночасні виклики чекають ту саму
   * перевірку. `fresh` — чи цей виклик сам її виконав (а не взяв із кешу чи чужого польоту).
   */
  read(): Promise<InternalProbeResult & { fresh: boolean }>;
};

/** Виконує перевірку з таймаутом; будь-яка помилка чи прострочення → fallback. */
async function guarded(
  name: string,
  check: () => Promise<ReadinessStatus>,
  fallback: ReadinessStatus,
): Promise<CheckResult & { status: ReadinessStatus }> {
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
      new Promise<CheckResult & { status: ReadinessStatus }>((resolve) => {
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

async function probeOnce({ db, redis }: { db: Db; redis: Redis }): Promise<InternalProbeResult> {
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

const allDown = (): InternalProbeResult => {
  const down: CheckResult = { status: 'down', latencyMs: null, message: 'error' };
  return {
    readiness: { ok: false, db: 'down', redis: 'down', worker: 'down' },
    internal: { mysql: down, redis: down, worker: down },
  };
};

/**
 * Внутрішні перевірки (mysql, redis, worker) — ті самі, що `GET /api/health`. Кожен виклик
 * `createInternalProbe` має власний кеш (роутер і монітор змін не ділять стан).
 */
export function createInternalProbe(deps: { db: Db; redis: Redis }): InternalProbe {
  // Готовий результат — на TTL від моменту завершення перевірки (`guarded` не відхиляється, а
  // `.catch` нижче — запобіжник, тож проміс завжди успішний).
  let cached: { result: InternalProbeResult; until: number } | null = null;
  let inFlight: Promise<InternalProbeResult> | null = null;
  return {
    async read() {
      if (cached && Date.now() < cached.until) return { ...cached.result, fresh: false };
      if (inFlight) return { ...(await inFlight), fresh: false };
      inFlight = probeOnce(deps)
        // Запобіжник: якщо щось у перевірці все ж відхилиться — «усе недоступне», а не 500.
        .catch(allDown)
        .then((result) => {
          cached = { result, until: Date.now() + HEALTH_CACHE_TTL_MS };
          return result;
        })
        .finally(() => {
          inFlight = null;
        });
      return { ...(await inFlight), fresh: true };
    },
  };
}
