import {
  HEALTH_DEGRADED_LATENCY_MS,
  result,
  type CheckContext,
  type CheckResult,
} from './model.js';

/**
 * HTTP-запит перевірки здоров'я. Адреси — лише з коду чи env власника (не від користувачів), тож
 * SSRF-захист `safe-fetch` тут не потрібен (і завадив би: `frontend` — внутрішня адреса); ліміт —
 * `ctx.signal` (3 с на всю перевірку, зокрема тіло). Без перенаправлень, тіло — до `maxBytes`.
 * Помилка — лише код (`timeout` / `network` / `too_large`), без URL: у шляху буває токен (Telegram).
 */
export type ProbeResponse = {
  ok: true;
  status: number;
  latencyMs: number;
  headers: Headers;
  body: string;
};
export type ProbeFailure = {
  ok: false;
  reason: 'timeout' | 'network' | 'too_large';
  latencyMs: number;
};

export type ProbeOptions = {
  method?: 'GET' | 'HEAD' | 'POST';
  headers?: Record<string, string>;
  /** Читати тіло (до `maxBytes`); інакше тіло відкидається. */
  readBody?: boolean;
  maxBytes?: number;
};

const USER_AGENT = 'nri-health-check';
const DEFAULT_MAX_BYTES = 64 * 1024;

export async function httpProbe(
  ctx: Pick<CheckContext, 'fetch' | 'signal'>,
  url: string,
  opts: ProbeOptions = {},
): Promise<ProbeResponse | ProbeFailure> {
  const started = Date.now();
  const elapsed = () => Math.max(0, Date.now() - started);
  try {
    const res = await ctx.fetch(url, {
      method: opts.method ?? 'GET',
      headers: { 'user-agent': USER_AGENT, ...opts.headers },
      redirect: 'manual',
      signal: ctx.signal,
    });
    const latencyMs = elapsed();
    let body = '';
    if (opts.readBody) {
      const max = opts.maxBytes ?? DEFAULT_MAX_BYTES;
      const declared = Number(res.headers.get('content-length'));
      if (Number.isFinite(declared) && declared > max) {
        await res.body?.cancel().catch(() => {});
        return { ok: false, reason: 'too_large', latencyMs };
      }
      const buf = await readLimited(res, max);
      if (buf === null) return { ok: false, reason: 'too_large', latencyMs };
      body = buf;
    } else {
      await res.body?.cancel().catch(() => {});
    }
    return { ok: true, status: res.status, latencyMs, headers: res.headers, body };
  } catch {
    return { ok: false, reason: ctx.signal.aborted ? 'timeout' : 'network', latencyMs: elapsed() };
  }
}

async function readLimited(res: Response, max: number): Promise<string | null> {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** Невдача запиту → `down` з причиною. */
export function failureResult(f: ProbeFailure): CheckResult {
  const message =
    f.reason === 'timeout'
      ? 'timeout'
      : f.reason === 'too_large'
        ? 'unexpected response size'
        : 'connection failed';
  return result('down', message, f.reason === 'timeout' ? null : f.latencyMs);
}

/** `ok` з урахуванням порогу повільної відповіді. */
export function okResult(latencyMs: number, message: string | null = null): CheckResult {
  if (latencyMs > HEALTH_DEGRADED_LATENCY_MS) {
    return result('degraded', `slow response (${latencyMs} ms)`, latencyMs);
  }
  return result('ok', message, latencyMs);
}

/** Типова оцінка HTTP-статусу: 429 — обмеження частоти, 5xx — збій. */
export function httpStatusResult(status: number, latencyMs: number): CheckResult | null {
  if (status === 429) return result('degraded', 'rate limited', latencyMs);
  if (status >= 500) return result('down', `HTTP ${status}`, latencyMs);
  return null;
}
