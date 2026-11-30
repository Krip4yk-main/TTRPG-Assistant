import type { Env } from '../config/env.js';
import { storageProvider } from './providers.js';
import { failureResult, httpProbe, httpStatusResult, okResult } from './probe.js';
import { s3List, type S3ListResult, type S3Target } from './s3.js';
import {
  BACKUP_STALE_MS,
  LOGS_ARCHIVE_DAYS,
  LOGS_ARCHIVE_STALE_MS,
  TLS_WARN_DAYS,
  result,
  type CheckContext,
  type CheckResult,
  type ServiceDef,
} from './model.js';

/**
 * Реєстр перевірок (План 25) — ЄДИНИЙ список сервісів у коді. Новий сервіс (моніторинг, пошта…) —
 * один запис тут: `isConfigured` (явне правило «не підключено»), `check` і, за потреби, провайдер.
 * Порядок записів — порядок у відповіді.
 */

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const isHttpsBase = (env: Env): boolean => /^https:\/\/[^/]/i.test(env.PUBLIC_BASE_URL);
const publicBase = (env: Env): string => env.PUBLIC_BASE_URL.replace(/\/+$/, '');

const telegramConfigured = (env: Env): boolean =>
  Boolean(env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_BOT_USERNAME);
const googleConfigured = (env: Env): boolean =>
  Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);
const discordConfigured = (env: Env): boolean =>
  Boolean(env.DISCORD_CLIENT_ID && env.DISCORD_CLIENT_SECRET);

function backupTarget(env: Env): S3Target | null {
  const {
    BACKUP_S3_ENDPOINT,
    BACKUP_S3_BUCKET,
    BACKUP_S3_ACCESS_KEY_ID,
    BACKUP_S3_SECRET_ACCESS_KEY,
  } = env;
  if (!BACKUP_S3_ENDPOINT || !BACKUP_S3_BUCKET || !BACKUP_S3_ACCESS_KEY_ID) return null;
  if (!BACKUP_S3_SECRET_ACCESS_KEY) return null;
  return {
    endpoint: BACKUP_S3_ENDPOINT,
    bucket: BACKUP_S3_BUCKET,
    accessKeyId: BACKUP_S3_ACCESS_KEY_ID,
    secretAccessKey: BACKUP_S3_SECRET_ACCESS_KEY,
    region: env.BACKUP_S3_REGION,
  };
}

function logArchiveTarget(env: Env): S3Target | null {
  const { LOG_ARCHIVE_ENDPOINT, LOG_ARCHIVE_BUCKET, LOG_ARCHIVE_ACCESS_KEY_ID } = env;
  if (!LOG_ARCHIVE_ENDPOINT || !LOG_ARCHIVE_BUCKET || !LOG_ARCHIVE_ACCESS_KEY_ID) return null;
  if (!env.LOG_ARCHIVE_SECRET_ACCESS_KEY) return null;
  return {
    endpoint: LOG_ARCHIVE_ENDPOINT,
    bucket: LOG_ARCHIVE_BUCKET,
    accessKeyId: LOG_ARCHIVE_ACCESS_KEY_ID,
    secretAccessKey: env.LOG_ARCHIVE_SECRET_ACCESS_KEY,
    region: env.LOG_ARCHIVE_REGION,
  };
}

/** Каталог щоденних бекапів у бакеті (як у scripts/ops/backup.sh: `nri/daily/`). */
export const BACKUP_DAILY_PREFIX = 'nri/daily/';
const BACKUP_FILE = /(^|\/)nri-\d{4}-\d{2}-\d{2}T\d{4}Z\.sql\.gz\.enc$/;

/** Невдалий перелік бакета → результат для сервісу сховища. */
function listFailure(res: Extract<S3ListResult, { ok: false }>): CheckResult {
  switch (res.reason) {
    case 'denied':
      return result('down', 'access denied', res.latencyMs);
    case 'not_found':
      return result('down', 'bucket not found', res.latencyMs);
    case 'http':
      return (
        httpStatusResult(res.httpStatus ?? 0, res.latencyMs) ??
        result('down', `HTTP ${res.httpStatus ?? 0}`, res.latencyMs)
      );
    default:
      return failureResult({ ok: false, reason: res.reason, latencyMs: res.latencyMs });
  }
}

const listBackups = (ctx: CheckContext): Promise<S3ListResult> =>
  ctx.memo('backup-list', () => s3List(ctx, backupTarget(ctx.env)!, BACKUP_DAILY_PREFIX));

const ageText = (ms: number): string =>
  ms < HOUR ? `${Math.max(0, Math.floor(ms / 60_000))} min` : `${Math.floor(ms / HOUR)} h`;

/** Будь-яка HTTP-відповідь (крім 5xx) — хост досяжний. */
async function reachable(ctx: CheckContext, url: string, method: 'GET' | 'HEAD' = 'GET') {
  const res = await httpProbe(ctx, url, { method });
  if (!res.ok) return failureResult(res);
  if (res.status >= 500) return result('down', `HTTP ${res.status}`, res.latencyMs);
  return okResult(res.latencyMs);
}

/** Очікуємо конкретний статус відповіді. */
async function expectStatus(ctx: CheckContext, url: string, ok: (status: number) => boolean) {
  const res = await httpProbe(ctx, url);
  if (!res.ok) return failureResult(res);
  if (ok(res.status)) return okResult(res.latencyMs);
  return (
    httpStatusResult(res.status, res.latencyMs) ??
    result('down', `HTTP ${res.status}`, res.latencyMs)
  );
}

const jsonOf = (body: string): Record<string, unknown> | null => {
  try {
    const v = JSON.parse(body) as unknown;
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};

/** `https://<…>.googleapis.com` чи `https://<…>.google.com` (без порту й облікових даних). */
function isGoogleHost(url: string): boolean {
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' || u.port !== '' || u.username || u.password) return false;
    return /(^|\.)(googleapis\.com|google\.com)$/i.test(u.hostname);
  } catch {
    return false;
  }
}

const AVATAR_CDNS: { label: string; url: string; enabled: (env: Env) => boolean }[] = [
  { label: 'discord', url: 'https://cdn.discordapp.com/', enabled: discordConfigured },
  { label: 'google', url: 'https://lh3.googleusercontent.com/', enabled: googleConfigured },
  { label: 'telegram', url: 'https://t.me/', enabled: telegramConfigured },
];

export const SERVICES: readonly ServiceDef[] = [
  // ---------- внутрішні ----------
  // mysql / redis / worker — як `/api/health` (кеш 2 с), обов'язкові; «не підключено» не бувають.
  { id: 'mysql', kind: 'internal', required: true, source: 'live', isConfigured: () => true },
  { id: 'redis', kind: 'internal', required: true, source: 'live', isConfigured: () => true },
  { id: 'worker', kind: 'internal', required: true, source: 'live', isConfigured: () => true },
  {
    // Сигнал життя бота (POST /api/internal/bot/heartbeat); без TELEGRAM_BOT_TOKEN бот не працює.
    id: 'bot',
    kind: 'internal',
    required: false,
    source: 'live',
    isConfigured: (env) => Boolean(env.TELEGRAM_BOT_TOKEN),
  },
  {
    // Останній успішний бекап = найновіший файл у `nri/daily/` позасерверного сховища.
    id: 'backup',
    kind: 'internal',
    required: false,
    source: 'polled',
    isConfigured: (env) => backupTarget(env) !== null,
    async check(ctx) {
      const res = await listBackups(ctx);
      if (!res.ok) return result('unknown', 'backup storage unavailable');
      // Перелік неповний — найновішого бекапу можемо не бачити.
      if (res.truncated) return result('unknown', 'backup listing truncated');
      const newest = Math.max(
        ...res.objects.filter((o) => BACKUP_FILE.test(o.key)).map((o) => o.lastModified),
      );
      if (!Number.isFinite(newest)) return result('stale', 'no backups found');
      const age = Date.now() - newest;
      return age > BACKUP_STALE_MS
        ? result('stale', `last backup ${ageText(age)} ago`)
        : result('ok', `last backup ${ageText(age)} ago`);
    },
  },
  {
    id: 'frontend',
    kind: 'internal',
    required: false,
    source: 'polled',
    isConfigured: (env) => Boolean(env.HEALTH_FRONTEND_URL),
    check: (ctx) => expectStatus(ctx, ctx.env.HEALTH_FRONTEND_URL!, (s) => s >= 200 && s < 300),
  },

  // ---------- сторонні ----------
  {
    // getMe тим самим токеном, яким шле бот. Токен — лише в шляху запиту, ніде більше.
    id: 'telegram_bot_api',
    kind: 'external',
    required: false,
    source: 'polled',
    isConfigured: telegramConfigured,
    async check(ctx) {
      const res = await httpProbe(
        ctx,
        `https://api.telegram.org/bot${ctx.env.TELEGRAM_BOT_TOKEN}/getMe`,
        {
          readBody: true,
        },
      );
      if (!res.ok) return failureResult(res);
      if (res.status === 401 || res.status === 404) {
        return result('down', 'token rejected', res.latencyMs);
      }
      const bad = httpStatusResult(res.status, res.latencyMs);
      if (bad) return bad;
      if (res.status === 200 && jsonOf(res.body)?.ok === true) return okResult(res.latencyMs);
      return result('down', `unexpected response (HTTP ${res.status})`, res.latencyMs);
    },
  },
  {
    id: 'telegram_login_widget',
    kind: 'external',
    required: false,
    source: 'polled',
    isConfigured: (env) => telegramConfigured(env) || Boolean(env.TELEGRAM_CLIENT_ID),
    // Вхід по OpenID скрипта віджета не потребує.
    check: (ctx) =>
      expectStatus(
        ctx,
        ctx.env.TELEGRAM_CLIENT_ID
          ? 'https://oauth.telegram.org/.well-known/openid-configuration'
          : 'https://telegram.org/js/telegram-widget.js',
        (s) => s === 200,
      ),
  },
  {
    // OIDC discovery + доступність ендпоінта токенів (будь-яка відповідь, крім 5xx).
    id: 'google_oauth',
    kind: 'external',
    required: false,
    source: 'polled',
    isConfigured: googleConfigured,
    provider: () => 'google_cloud',
    async check(ctx) {
      const disc = await httpProbe(
        ctx,
        'https://accounts.google.com/.well-known/openid-configuration',
        { readBody: true },
      );
      if (!disc.ok) return failureResult(disc);
      const bad = httpStatusResult(disc.status, disc.latencyMs);
      if (bad) return bad;
      const tokenUrl = disc.status === 200 ? jsonOf(disc.body)?.token_endpoint : undefined;
      if (typeof tokenUrl !== 'string' || !/^https:\/\//.test(tokenUrl)) {
        return result('down', 'discovery document invalid', disc.latencyMs);
      }
      // Ходимо лише на хости Google: адреса з відповіді не веде нас деінде.
      if (!isGoogleHost(tokenUrl)) {
        return result('degraded', 'unexpected token endpoint', disc.latencyMs);
      }
      const token = await httpProbe(ctx, tokenUrl, { method: 'HEAD' });
      if (!token.ok) return { ...failureResult(token), message: 'token endpoint unreachable' };
      const latency = disc.latencyMs + token.latencyMs;
      if (token.status >= 500) return result('degraded', 'token endpoint error', latency);
      return okResult(latency);
    },
  },
  {
    // Без авторизації й без витрати лімітів: `GET /gateway`.
    id: 'discord_api',
    kind: 'external',
    required: false,
    source: 'polled',
    isConfigured: discordConfigured,
    provider: () => 'discord',
    async check(ctx) {
      const res = await httpProbe(ctx, 'https://discord.com/api/v10/gateway', { readBody: true });
      if (!res.ok) return failureResult(res);
      const bad = httpStatusResult(res.status, res.latencyMs);
      if (bad) return bad;
      if (res.status === 200 && typeof jsonOf(res.body)?.url === 'string') {
        return okResult(res.latencyMs);
      }
      return result('down', `unexpected response (HTTP ${res.status})`, res.latencyMs);
    },
  },
  {
    // CDN аватарів підключених провайдерів входу: HEAD кореня, без конкретних користувачів.
    id: 'avatar_cdns',
    kind: 'external',
    required: false,
    source: 'polled',
    isConfigured: (env) => AVATAR_CDNS.some((c) => c.enabled(env)),
    async check(ctx) {
      const cdns = AVATAR_CDNS.filter((c) => c.enabled(ctx.env));
      const results = await Promise.all(cdns.map((c) => reachable(ctx, c.url, 'HEAD')));
      const failed = cdns.filter((_, i) => results[i]!.status === 'down').map((c) => c.label);
      const latency = Math.max(...results.map((r) => r.latencyMs ?? 0));
      if (failed.length === cdns.length) return result('down', `unreachable: ${failed.join(', ')}`);
      if (failed.length > 0)
        return result('degraded', `unreachable: ${failed.join(', ')}`, latency);
      const slow = results.find((r) => r.status === 'degraded');
      return slow ? result('degraded', slow.message, latency) : result('ok', null, latency);
    },
  },
  {
    // Доступ до бакета бекапів (той самий перелік, що й для `backup`).
    id: 'backup_storage',
    kind: 'external',
    required: false,
    source: 'polled',
    isConfigured: (env) => backupTarget(env) !== null,
    provider: (env) => storageProvider(env.BACKUP_S3_ENDPOINT),
    async check(ctx) {
      const res = await listBackups(ctx);
      return res.ok ? okResult(res.latencyMs) : listFailure(res);
    },
  },
  {
    // Доступність Axiom (без токена: бекенд його не має; доставку робить Vector).
    id: 'logs_axiom',
    kind: 'external',
    required: false,
    source: 'polled',
    isConfigured: (env) => Boolean(env.AXIOM_DATASET),
    provider: () => 'axiom',
    check: (ctx) => reachable(ctx, ctx.env.AXIOM_URL),
  },
  {
    // Архів логів: найновіший файл за сьогодні/вчора (`<prefix>/date=РРРР-ММ-ДД/`).
    id: 'logs_archive',
    kind: 'external',
    required: false,
    source: 'polled',
    isConfigured: (env) => logArchiveTarget(env) !== null,
    provider: (env) => storageProvider(env.LOG_ARCHIVE_ENDPOINT),
    async check(ctx) {
      const target = logArchiveTarget(ctx.env)!;
      const prefix = ctx.env.LOG_ARCHIVE_PREFIX.replace(/\/+$/, '');
      const now = Date.now();
      // Від сьогодні назад, доки не знайдемо файл: зазвичай — один перелік.
      let latency = 0;
      let newest = -Infinity;
      let partly = false;
      for (let i = 0; i < LOGS_ARCHIVE_DAYS; i++) {
        const day = new Date(now - i * DAY).toISOString().slice(0, 10);
        const list = await s3List(ctx, target, `${prefix}/date=${day}/`);
        latency += list.latencyMs;
        if (!list.ok) {
          if (i === 0) return listFailure(list);
          // Частина переліку не вдалась — не мовчимо, а кажемо, що бачимо не все.
          partly = true;
          break;
        }
        if (list.truncated) return result('unknown', 'archive listing truncated', latency);
        newest = Math.max(newest, ...list.objects.map((o) => o.lastModified));
        if (Number.isFinite(newest)) break;
      }
      if (partly) return result('degraded', 'archive listing partly failed', latency);
      if (!Number.isFinite(newest)) {
        return result('stale', `no uploads in the last ${LOGS_ARCHIVE_DAYS} days`, latency);
      }
      const age = now - newest;
      if (age > LOGS_ARCHIVE_STALE_MS) {
        return result('stale', `last upload ${ageText(age)} ago`, latency);
      }
      return okResult(latency, `last upload ${ageText(age)} ago`);
    },
  },
  {
    // Сертифікат домену PUBLIC_BASE_URL (Let's Encrypt через Caddy): днів до завершення.
    id: 'tls_certificate',
    kind: 'external',
    required: false,
    source: 'polled',
    isConfigured: isHttpsBase,
    async check(ctx) {
      const url = new URL(ctx.env.PUBLIC_BASE_URL);
      const started = Date.now();
      let info;
      try {
        info = await ctx.tls(url.hostname, Number(url.port) || 443, ctx.signal);
      } catch {
        return result('down', ctx.signal.aborted ? 'timeout' : 'connection failed');
      }
      const latency = Date.now() - started;
      if (info.errorCode === 'CERT_HAS_EXPIRED')
        return result('down', 'certificate expired', latency);
      if (!info.authorized || info.validTo === null) {
        return result('down', 'certificate invalid', latency);
      }
      const days = Math.floor((info.validTo - Date.now()) / DAY);
      if (info.validTo <= Date.now()) return result('down', 'certificate expired', latency);
      if (days < TLS_WARN_DAYS) {
        return result('degraded', `certificate expires in ${days} days`, latency);
      }
      return result('ok', `certificate expires in ${days} days`, latency);
    },
  },
  {
    // Домен резолвиться й відповідає ззовні по HTTPS.
    id: 'dns_public',
    kind: 'external',
    required: false,
    source: 'polled',
    isConfigured: isHttpsBase,
    check: (ctx) => expectStatus(ctx, `${publicBase(ctx.env)}/api/health/live`, (s) => s === 200),
  },
  {
    // Домен за Cloudflare (CLOUDFLARE_PROXIED=true): відповідає `/cdn-cgi/trace` Cloudflare.
    id: 'cloudflare',
    kind: 'external',
    required: false,
    source: 'polled',
    isConfigured: (env) => isHttpsBase(env) && env.CLOUDFLARE_PROXIED,
    provider: () => 'cloudflare',
    async check(ctx) {
      const res = await httpProbe(ctx, `${publicBase(ctx.env)}/cdn-cgi/trace`, { readBody: true });
      if (!res.ok) return failureResult(res);
      const bad = httpStatusResult(res.status, res.latencyMs);
      if (bad) return bad;
      if (res.status === 200 && /^h=/m.test(res.body)) return okResult(res.latencyMs);
      return result('degraded', 'domain not served via cloudflare', res.latencyMs);
    },
  },
  {
    // Вихідний HTTPS (перевірка картинок, імпорт календарів): завжди підключений.
    id: 'internet_outbound',
    kind: 'external',
    required: false,
    source: 'polled',
    isConfigured: () => true,
    check: (ctx) =>
      expectStatus(ctx, 'https://www.gstatic.com/generate_204', (s) => s === 204 || s === 200),
  },
];

export const SERVICE_IDS: readonly string[] = SERVICES.map((s) => s.id);

export function getService(id: string): ServiceDef | undefined {
  return SERVICES.find((s) => s.id === id);
}
