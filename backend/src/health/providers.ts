import type { ProviderStatus } from '@nri/shared';
import { logger } from '../lib/logger.js';
import { httpProbe } from './probe.js';
import {
  HEALTH_PROVIDERS_KEY,
  PROVIDER_REFRESH_MS,
  type CheckContext,
  type ProviderSnapshot,
} from './model.js';

/**
 * Публічні сторінки статусу провайдерів (перевірено 2026-11-28):
 * - Discord, Cloudflare, Axiom — Atlassian Statuspage, `/api/v2/status.json` (`status.indicator`);
 * - Google Cloud — `status.cloud.google.com/incidents.json` (відкриті інциденти — без `end`);
 * - Backblaze — сторінка є (FireHydrant), але без машиночитного API: лише посилання, статус `unknown`.
 * Telegram офіційної сторінки статусу не має — `provider` у його записах відсутній.
 */
export type ProviderDef = {
  id: string;
  /** Сторінка для людей (у відповіді). */
  url: string;
  /** Машиночитне джерело; `null` — лише посилання. */
  feed: { kind: 'statuspage' | 'google_cloud'; url: string } | null;
};

export const PROVIDERS = {
  discord: {
    id: 'discord',
    url: 'https://discordstatus.com',
    feed: { kind: 'statuspage', url: 'https://discordstatus.com/api/v2/status.json' },
  },
  cloudflare: {
    id: 'cloudflare',
    url: 'https://www.cloudflarestatus.com',
    feed: { kind: 'statuspage', url: 'https://www.cloudflarestatus.com/api/v2/status.json' },
  },
  axiom: {
    id: 'axiom',
    url: 'https://status.axiom.co',
    feed: { kind: 'statuspage', url: 'https://status.axiom.co/api/v2/status.json' },
  },
  google_cloud: {
    id: 'google_cloud',
    url: 'https://status.cloud.google.com',
    feed: { kind: 'google_cloud', url: 'https://status.cloud.google.com/incidents.json' },
  },
  backblaze: { id: 'backblaze', url: 'https://status.backblaze.com', feed: null },
} as const satisfies Record<string, ProviderDef>;

export type ProviderId = keyof typeof PROVIDERS;

/** Провайдер S3-сховища за адресою: R2 → Cloudflare, B2 → Backblaze, інше — немає. */
export function storageProvider(endpoint: string | undefined): ProviderId | null {
  if (!endpoint) return null;
  let host: string;
  try {
    host = new URL(endpoint).hostname.toLowerCase();
  } catch {
    return null;
  }
  if (host.endsWith('.r2.cloudflarestorage.com')) return 'cloudflare';
  if (host.endsWith('.backblazeb2.com')) return 'backblaze';
  return null;
}

const STATUSPAGE: Record<string, ProviderStatus> = {
  none: 'operational',
  minor: 'degraded',
  major: 'partial_outage',
  critical: 'major_outage',
  maintenance: 'maintenance',
};

/** Statuspage `status.json` → наш статус. */
export function parseStatuspage(body: string): ProviderStatus {
  try {
    const data = JSON.parse(body) as { status?: { indicator?: unknown } };
    const ind = data.status?.indicator;
    return (typeof ind === 'string' && STATUSPAGE[ind]) || 'unknown';
  } catch {
    return 'unknown';
  }
}

const GCP_SEVERITY: Record<string, ProviderStatus> = {
  low: 'degraded',
  medium: 'partial_outage',
  high: 'major_outage',
};
const RANK: ProviderStatus[] = ['operational', 'degraded', 'partial_outage', 'major_outage'];

/** Google Cloud `incidents.json`: найгірша серйозність серед відкритих інцидентів. */
export function parseGoogleCloud(body: string): ProviderStatus {
  try {
    const list = JSON.parse(body) as unknown;
    if (!Array.isArray(list)) return 'unknown';
    let worst: ProviderStatus = 'operational';
    for (const inc of list as { end?: unknown; severity?: unknown }[]) {
      if (inc?.end) continue;
      const s = (typeof inc?.severity === 'string' && GCP_SEVERITY[inc.severity]) || 'degraded';
      if (RANK.indexOf(s) > RANK.indexOf(worst)) worst = s;
    }
    return worst;
  } catch {
    return 'unknown';
  }
}

async function fetchProviderStatus(
  ctx: Pick<CheckContext, 'fetch' | 'signal'>,
  def: ProviderDef,
): Promise<ProviderStatus> {
  if (!def.feed) return 'unknown';
  const res = await httpProbe(ctx, def.feed.url, {
    readBody: true,
    headers: { accept: 'application/json' },
    // incidents.json Google Cloud — сотні КБ (історія інцидентів).
    maxBytes: 2 * 1024 * 1024,
  });
  if (!res.ok || res.status !== 200) return 'unknown';
  return def.feed.kind === 'statuspage' ? parseStatuspage(res.body) : parseGoogleCloud(res.body);
}

/** Статус провайдера з Redis (`null` — ще не отримано або Redis недоступний). */
export async function readProviders(
  redis: CheckContext['redis'],
): Promise<Record<string, ProviderSnapshot>> {
  const raw = await redis.hgetall(HEALTH_PROVIDERS_KEY);
  const out: Record<string, ProviderSnapshot> = {};
  for (const [id, json] of Object.entries(raw)) {
    try {
      out[id] = JSON.parse(json) as ProviderSnapshot;
    } catch {
      // пошкоджений запис — як відсутній
    }
  }
  return out;
}

/**
 * Оновлює статуси потрібних провайдерів, якщо збереженому понад 5 хв (не частіше — ліміти
 * й ввічливість). Невдача — `unknown` з поточним часом (наступна спроба теж через 5 хв).
 */
export async function refreshProviders(
  ctx: Pick<CheckContext, 'fetch' | 'signal' | 'redis'>,
  ids: readonly ProviderId[],
  now: number = Date.now(),
): Promise<void> {
  if (ids.length === 0) return;
  const current = await readProviders(ctx.redis);
  const due = [...new Set(ids)].filter((id) => {
    const at = current[id] ? Date.parse(current[id].checkedAt) : NaN;
    return !(Number.isFinite(at) && now - at < PROVIDER_REFRESH_MS);
  });
  await Promise.all(
    due.map(async (id) => {
      const status = await fetchProviderStatus(ctx, PROVIDERS[id]).catch(
        (): ProviderStatus => 'unknown',
      );
      const snap: ProviderSnapshot = { status, checkedAt: new Date(now).toISOString() };
      await ctx.redis.hset(HEALTH_PROVIDERS_KEY, id, JSON.stringify(snap));
      if (current[id]?.status !== status) {
        logger.info({ provider: id, status }, `health: provider ${id} is ${status}`);
      }
    }),
  );
}
