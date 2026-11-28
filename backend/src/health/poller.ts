import { randomUUID } from 'node:crypto';
import type { Env } from '../config/env.js';
import type { Redis } from '../redis/client.js';
import { logger } from '../lib/logger.js';
import { refreshProviders, type ProviderId } from './providers.js';
import { getService, SERVICES } from './registry.js';
import { defaultTlsProbe, type TlsProbe } from './tls.js';
import {
  POLL_CHECK_TIMEOUT_MS,
  HEALTH_POLL_EVERY_MS,
  HEALTH_POLL_LOCK_KEY,
  HEALTH_RESULTS_KEY,
  result,
  type CheckContext,
  type CheckResult,
  type HealthFetch,
  type ServiceDef,
  type StoredResult,
} from './model.js';

/** DI для тестів: мережа й TLS (у роботі — глобальний `fetch` і справжнє TLS-рукостискання). */
export type HealthProbes = { fetch?: HealthFetch; tls?: TlsProbe };
export type HealthPollerDeps = { env: Env; redis: Redis; healthProbes?: HealthProbes };

type Memo = CheckContext['memo'];

function newMemo(): Memo {
  const cache = new Map<string, Promise<unknown>>();
  return <T>(key: string, fn: () => Promise<T>): Promise<T> => {
    let p = cache.get(key) as Promise<T> | undefined;
    if (!p) {
      p = fn();
      cache.set(key, p);
    }
    return p;
  };
}

/**
 * Виконує перевірку одного сервісу з жорстким лімітом 3 с (сигнал + гонка: навіть перевірка, що
 * ігнорує сигнал, не триває довше). Не підключений — `not_configured` без жодних звернень.
 */
async function execute(deps: HealthPollerDeps, def: ServiceDef, memo: Memo): Promise<CheckResult> {
  if (!def.isConfigured(deps.env)) return result('not_configured');
  if (!def.check) return result('unknown', 'no check defined');
  const ac = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const ctx: CheckContext = {
    env: deps.env,
    redis: deps.redis,
    fetch: deps.healthProbes?.fetch ?? ((url, init) => fetch(url, init)),
    tls: deps.healthProbes?.tls ?? defaultTlsProbe,
    signal: ac.signal,
    memo,
  };
  try {
    return await Promise.race([
      def.check(ctx),
      new Promise<CheckResult>((resolve) => {
        timer = setTimeout(() => {
          ac.abort();
          resolve(result('down', 'timeout'));
        }, POLL_CHECK_TIMEOUT_MS);
      }),
    ]);
  } catch (err) {
    // Лише назва помилки: у тексті може бути URL (а в ньому — токен).
    logger.warn(
      { service: def.id, errName: err instanceof Error ? err.name : 'unknown' },
      `health: ${def.id} check threw`,
    );
    return result('unknown', 'check failed');
  } finally {
    clearTimeout(timer);
    ac.abort();
  }
}

async function readStored(redis: Redis, id: string): Promise<StoredResult | null> {
  try {
    const raw = await redis.hget(HEALTH_RESULTS_KEY, id);
    return raw ? (JSON.parse(raw) as StoredResult) : null;
  } catch {
    return null;
  }
}

async function store(deps: HealthPollerDeps, id: string, res: CheckResult): Promise<StoredResult> {
  const stored: StoredResult = { ...res, checkedAt: new Date().toISOString() };
  const prev = await readStored(deps.redis, id);
  await deps.redis.hset(HEALTH_RESULTS_KEY, id, JSON.stringify(stored));
  if (prev?.status !== stored.status) {
    const bad =
      stored.status === 'down' || stored.status === 'stale' || stored.status === 'degraded';
    logger[bad ? 'warn' : 'info'](
      { service: id, from: prev?.status ?? 'unknown', to: stored.status, reason: stored.message },
      `health: ${id} ${prev?.status ?? 'unknown'} -> ${stored.status}`,
    );
  }
  return stored;
}

/** Провайдери підключених сервісів (для не підключених сторінки статусу не опитуються). */
function providersFor(env: Env, defs: readonly ServiceDef[]): ProviderId[] {
  return defs
    .filter((d) => d.isConfigured(env))
    .map((d) => d.provider?.(env) ?? null)
    .filter((p): p is ProviderId => p !== null);
}

async function refreshProvidersFor(deps: HealthPollerDeps, defs: readonly ServiceDef[]) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), POLL_CHECK_TIMEOUT_MS);
  try {
    await refreshProviders(
      {
        fetch: deps.healthProbes?.fetch ?? ((url, init) => fetch(url, init)),
        signal: ac.signal,
        redis: deps.redis,
      },
      providersFor(deps.env, defs),
    );
  } catch (err) {
    logger.warn({ err }, 'health: provider status refresh failed');
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Позачергова перевірка одного сервісу (гачок для тригерів Плану 25, Task 2): виконує, пише в
 * Redis і повертає результат. Для `live`-сервісів (mysql/redis/worker/bot) нічого не робить —
 * повертає `null` (їх рахує сам знімок).
 */
export async function runServiceCheck(
  deps: HealthPollerDeps,
  id: string,
): Promise<StoredResult | null> {
  const def = getService(id);
  if (!def || def.source !== 'polled') return null;
  const res = await execute(deps, def, newMemo());
  return store(deps, id, res);
}

/**
 * Один раунд опитувача: усі `polled`-сервіси паралельно (кожен ≤ 3 с), результат — у Redis,
 * плюс статуси провайдерів (не частіше разу на 5 хв). Повертає результати за id.
 */
export async function pollOnce(deps: HealthPollerDeps): Promise<Record<string, StoredResult>> {
  const defs = SERVICES.filter((d) => d.source === 'polled');
  const memo = newMemo();
  const [results] = await Promise.all([
    Promise.all(
      defs.map(async (d) => [d.id, await store(deps, d.id, await execute(deps, d, memo))] as const),
    ),
    refreshProvidersFor(deps, defs),
  ]);
  return Object.fromEntries(results);
}

export type HealthPoller = { stop(): Promise<void> };

export type HealthPollerOptions = {
  everyMs?: number;
  /** Після кожного власного раунду (монітор змін порівнює стан і розсилає `health.changed`). */
  onRound?: () => Promise<void>;
};

/**
 * Фоновий опитувач (запускається разом із воркером задач): раз на `everyMs`. Кілька інстансів
 * бекенду — раунд робить лише той, хто взяв лок у Redis (ліміти сторонніх API не множаться).
 * Лок живе рівно `everyMs` від початку раунду і не знімається: наступний раунд (будь-якого
 * інстансу) — не раніше ніж за `everyMs`, тож жоден сервіс не опитується частіше разу на
 * `everyMs` (крім позачергових перевірок за тригерами з власним придушенням).
 */
export function startHealthPoller(
  deps: HealthPollerDeps,
  { everyMs = HEALTH_POLL_EVERY_MS, onRound }: HealthPollerOptions = {},
): HealthPoller {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let current: Promise<void> = Promise.resolve();
  const owner = randomUUID();

  const tick = (): void => {
    if (stopped) return;
    current = (async () => {
      try {
        const got = await deps.redis.set(HEALTH_POLL_LOCK_KEY, owner, 'PX', everyMs, 'NX');
        if (got === 'OK') {
          await pollOnce(deps);
          await onRound?.();
        }
      } catch (err) {
        logger.error({ err }, 'health poller error');
      }
    })().finally(() => {
      if (!stopped) timer = setTimeout(tick, everyMs);
    });
  };
  timer = setTimeout(tick, 0);

  return {
    async stop() {
      stopped = true;
      clearTimeout(timer);
      await current;
    },
  };
}
