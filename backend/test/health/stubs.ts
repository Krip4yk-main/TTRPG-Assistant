import { vi } from 'vitest';
import type { Env } from '../../src/config/env.js';
import type { HealthFetch } from '../../src/health/model.js';
import type { TlsInfo, TlsProbe } from '../../src/health/tls.js';

/** Фальшиві секрети збираються під час виконання (без рядків, схожих на справжні токени). */
export const FAKE_TG_TOKEN = ['123456789', 'X'.repeat(35)].join(':');
/** Ключ бекенду для R2 лише на читання (бекапи й архів логів). */
export const FAKE_S3_SECRET = ['fake', 'r2', 'read', 'secret', 'q'.repeat(24)].join('-');

/** ID акаунта Cloudflare (32 шістнадцяткові символи) і маршрути заглушки до бакетів R2. */
export const R2_ACCOUNT = 'a'.repeat(32);
export const BACKUP_ROUTE = `${R2_ACCOUNT}.r2.cloudflarestorage.com/backup-bucket`;
export const LOGS_ROUTE = `${R2_ACCOUNT}.r2.cloudflarestorage.com/logs-bucket`;

/** Усі сервіси підключені. */
export const FULL_ENV: Partial<Env> = {
  TELEGRAM_BOT_TOKEN: FAKE_TG_TOKEN,
  TELEGRAM_BOT_USERNAME: 'nri_test_bot',
  GOOGLE_CLIENT_ID: 'google-client-id',
  GOOGLE_CLIENT_SECRET: ['fake', 'google', 'secret'].join('-'),
  DISCORD_CLIENT_ID: 'discord-client-id',
  DISCORD_CLIENT_SECRET: ['fake', 'discord', 'secret'].join('-'),
  R2_ACCOUNT_ID: R2_ACCOUNT,
  R2_BACKUP_BUCKET: 'backup-bucket',
  R2_LOGS_BUCKET: 'logs-bucket',
  R2_LOGS_PREFIX: 'logs',
  R2_READ_ACCESS_KEY_ID: 'fake-r2-read-key-id',
  R2_READ_SECRET_ACCESS_KEY: FAKE_S3_SECRET,
  PUBLIC_BASE_URL: 'https://nri.example',
  CLOUDFLARE_PROXIED: true,
  HEALTH_FRONTEND_URL: 'http://frontend:8080/',
};

export type Handler = (url: URL, init: RequestInit | undefined) => Response | Promise<Response>;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export const listXml = (objects: { key: string; at: number }[]): string =>
  `<?xml version="1.0" encoding="UTF-8"?><ListBucketResult><KeyCount>${objects.length}</KeyCount>${objects
    .map(
      (o) =>
        `<Contents><Key>${o.key}</Key><LastModified>${new Date(o.at).toISOString()}</LastModified></Contents>`,
    )
    .join('')}</ListBucketResult>`;

const backupName = (at: number) =>
  `nri-${new Date(at).toISOString().slice(0, 16).replace(/:/g, '')}Z.sql.gz.enc`;

/** Ім'я бекапу у форматі backup.sh: `nri-YYYY-MM-DDTHHMMZ.sql.gz.enc`. */
export const backupKey = (at: number): string => `nri/daily/${backupName(at)}`;

/** Відповіді «усе працює» за ключем `host + pathname`. */
export function happyRoutes(): Record<string, Handler> {
  return {
    [`api.telegram.org/bot${FAKE_TG_TOKEN}/getMe`]: () => json({ ok: true, result: { id: 1 } }),
    'telegram.org/js/telegram-widget.js': () => new Response('/* widget */'),
    'accounts.google.com/.well-known/openid-configuration': () =>
      json({ token_endpoint: 'https://oauth2.googleapis.com/token' }),
    'oauth2.googleapis.com/token': () => new Response(null, { status: 405 }),
    'discord.com/api/v10/gateway': () => json({ url: 'wss://gateway.discord.gg' }),
    'cdn.discordapp.com/': () => new Response(null, { status: 404 }),
    'lh3.googleusercontent.com/': () => new Response(null, { status: 404 }),
    't.me/': () => new Response(null, { status: 200 }),
    [BACKUP_ROUTE]: () =>
      new Response(
        listXml([{ key: backupKey(Date.now() - 2 * 3_600_000), at: Date.now() - 2 * 3_600_000 }]),
      ),
    [LOGS_ROUTE]: (url) =>
      new Response(
        url.searchParams.get('prefix')?.includes(new Date().toISOString().slice(0, 10))
          ? listXml([{ key: 'logs/date=x/a.log.gz', at: Date.now() - 30 * 60_000 }])
          : listXml([]),
      ),
    'nri.example/api/health/live': () => json({ ok: true }),
    'nri.example/cdn-cgi/trace': () => new Response('fl=1\nh=nri.example\nip=x\n'),
    'www.gstatic.com/generate_204': () => new Response(null, { status: 204 }),
    'frontend:8080/': () => new Response('<!doctype html>'),
    'discordstatus.com/api/v2/status.json': () => json({ status: { indicator: 'none' } }),
    'www.cloudflarestatus.com/api/v2/status.json': () => json({ status: { indicator: 'none' } }),
    'status.cloud.google.com/incidents.json': () =>
      json([{ end: '2026-01-01T00:00:00Z', severity: 'high' }]),
  };
}

export type StubFetch = HealthFetch & { calls: string[]; routes: Record<string, Handler> };

/** Заглушка мережі: невідома адреса — мережева помилка (справжніх звернень немає ніколи). */
export function stubFetch(overrides: Record<string, Handler> = {}): StubFetch {
  const routes = { ...happyRoutes(), ...overrides };
  const calls: string[] = [];
  const fn = (async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    const key = `${url.host}${url.pathname}`;
    calls.push(key);
    const handler = routes[key];
    if (!handler) throw new TypeError('fetch failed');
    if (init?.signal?.aborted) throw new DOMException('aborted', 'AbortError');
    return handler(url, init);
  }) as StubFetch;
  fn.calls = calls;
  fn.routes = routes;
  return fn;
}

/** Обробник, що «зависає» до скасування сигналом (перевірка таймауту). */
export const hang: Handler = (_url, init) =>
  new Promise((_, reject) => {
    init?.signal?.addEventListener('abort', () =>
      reject(new DOMException('aborted', 'AbortError')),
    );
  });

/** Обробник, що відповідає «повільно»: зсуває тестовий годинник на `ms`. */
export const slow =
  (ms: number, inner: Handler): Handler =>
  async (url, init) => {
    vi.setSystemTime(Date.now() + ms);
    return inner(url, init);
  };

export const goodCert = (): TlsInfo => ({
  authorized: true,
  errorCode: null,
  validTo: Date.now() + 60 * 86_400_000,
});

export function stubTls(
  info: () => TlsInfo | Promise<TlsInfo> = goodCert,
): TlsProbe & { calls: number } {
  const fn = (async () => {
    fn.calls++;
    return info();
  }) as unknown as TlsProbe & { calls: number };
  fn.calls = 0;
  return fn;
}
