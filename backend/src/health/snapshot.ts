import {
  HEALTH_SCHEMA_VERSION,
  overallHealthStatus,
  type HealthServiceDto,
  type HealthServicesResponse,
} from '@nri/shared';
import type { Env } from '../config/env.js';
import type { Redis } from '../redis/client.js';
import { appVersion } from '../lib/version.js';
import { PROVIDERS, readProviders } from './providers.js';
import { SERVICES } from './registry.js';
import {
  BOT_HEARTBEAT_KEY,
  BOT_HEARTBEAT_STALE_MS,
  BOT_HEARTBEAT_TTL_S,
  HEALTH_RESULTS_KEY,
  POLLED_RESULT_MAX_AGE_MS,
  result,
  type CheckResult,
  type ProviderSnapshot,
  type StoredResult,
} from './model.js';

/** Результати внутрішніх перевірок, які рахує `/api/health` (кеш 2 с). */
export type InternalResults = Record<'mysql' | 'redis' | 'worker', CheckResult>;

const MESSAGE_MAX = 200;
const OUTAGE = new Set(['partial_outage', 'major_outage']);

/** Сигнал життя бота з Redis: свіжий (≤ 90 с) — `ok`, інакше `down`. */
export async function checkBot(redis: Redis, now: number = Date.now()): Promise<CheckResult> {
  let raw: string | null;
  try {
    raw = await redis.get(BOT_HEARTBEAT_KEY);
  } catch {
    return result('unknown', 'heartbeat unavailable');
  }
  const at = raw === null ? NaN : Number(raw);
  if (!Number.isFinite(at)) return result('down', 'no heartbeat received');
  const age = now - at;
  if (age > BOT_HEARTBEAT_STALE_MS) {
    return result('down', `no heartbeat for ${Math.floor(age / 1000)} s`);
  }
  return result('ok');
}

/** Записує сигнал життя бота (внутрішній API). */
export async function recordBotHeartbeat(redis: Redis, now: number = Date.now()): Promise<void> {
  await redis.set(BOT_HEARTBEAT_KEY, String(now), 'EX', BOT_HEARTBEAT_TTL_S);
}

async function readResults(redis: Redis): Promise<Record<string, StoredResult> | null> {
  try {
    const raw = await redis.hgetall(HEALTH_RESULTS_KEY);
    const out: Record<string, StoredResult> = {};
    for (const [id, json] of Object.entries(raw)) {
      try {
        out[id] = JSON.parse(json) as StoredResult;
      } catch {
        // пошкоджений запис — як відсутній
      }
    }
    return out;
  } catch {
    return null;
  }
}

/**
 * Повний знімок у форматі `GET /api/health/services` (schemaVersion 1). Жодних мережевих
 * звернень: внутрішні — з `internal`, бот — з Redis, решта — останній результат опитувача.
 * Гачок для Plan 25 Task 2 (`health.snapshot` / порівняння в воркері).
 */
export async function buildHealthSnapshot(
  deps: { env: Env; redis: Redis },
  internal: InternalResults,
  now: number = Date.now(),
): Promise<HealthServicesResponse> {
  const nowIso = new Date(now).toISOString();
  const [stored, providers, bot] = await Promise.all([
    readResults(deps.redis),
    readProviders(deps.redis).catch((): Record<string, ProviderSnapshot> => ({})),
    checkBot(deps.redis, now),
  ]);

  const shown = SERVICES.filter((def) => !def.hideWhenNotConfigured || def.isConfigured(deps.env));
  const services = shown.map((def): HealthServiceDto => {
    const configured = def.isConfigured(deps.env);
    let res: CheckResult;
    let checkedAt: string | null = nowIso;
    if (!configured) {
      res = result('not_configured');
    } else if (def.id === 'mysql' || def.id === 'redis' || def.id === 'worker') {
      res = internal[def.id];
    } else if (def.id === 'bot') {
      res = bot;
    } else {
      const s = stored?.[def.id];
      const at = s ? Date.parse(s.checkedAt) : NaN;
      if (stored === null) {
        res = result('unknown', 'results unavailable');
        checkedAt = null;
      } else if (!s || !Number.isFinite(at)) {
        res = result('unknown', 'not checked yet');
        checkedAt = null;
      } else if (now - at > POLLED_RESULT_MAX_AGE_MS) {
        res = result('unknown', 'check result outdated');
        checkedAt = s.checkedAt;
      } else {
        res = s;
        checkedAt = s.checkedAt;
      }
    }

    const out: HealthServiceDto = {
      id: def.id,
      kind: def.kind,
      required: def.required,
      status: res.status,
      latencyMs: res.latencyMs === null ? null : Math.max(0, Math.round(res.latencyMs)),
      checkedAt,
      message: res.message,
    };
    const pid = configured ? (def.provider?.(deps.env) ?? null) : null;
    if (pid) {
      const p = providers[pid];
      out.provider = {
        status: p?.status ?? 'unknown',
        url: PROVIDERS[pid].url,
        checkedAt: p?.checkedAt ?? null,
      };
      // Наша перевірка «лежить», а провайдер повідомляє збій — кажемо, що лежить у них.
      if (out.status === 'down' && OUTAGE.has(out.provider.status)) {
        out.message = `${out.message ?? 'down'}; provider reports ${out.provider.status}`;
      }
    }
    if (out.message && out.message.length > MESSAGE_MAX)
      out.message = out.message.slice(0, MESSAGE_MAX);
    return out;
  });

  return {
    schemaVersion: HEALTH_SCHEMA_VERSION,
    status: overallHealthStatus(services),
    env: deps.env.DEPLOY_ENV,
    version: appVersion(),
    checkedAt: nowIso,
    services,
  };
}
