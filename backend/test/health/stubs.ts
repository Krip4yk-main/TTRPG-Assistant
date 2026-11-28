import { vi } from 'vitest';
import type { Env } from '../../src/config/env.js';
import type { HealthFetch } from '../../src/health/model.js';
import type { TlsInfo, TlsProbe } from '../../src/health/tls.js';

/** Фальшиві секрети збираються під час виконання (без рядків, схожих на справжні токени). */
export const FAKE_TG_TOKEN = ['123456789', 'X'.repeat(35)].join(':');
export const FAKE_S3_SECRET = ['fake', 's3', 'secret', 'q'.repeat(24)].join('-');
export const FAKE_ARCHIVE_SECRET = ['fake', 'archive', 'secret', 'w'.repeat(24)].join('-');

export const BACKUP_ENDPOINT = 'https://acct.r2.cloudflarestorage.com';
export const ARCHIVE_ENDPOINT = 'https://s3.us-west-004.backblazeb2.com';

/** Усі сервіси підключені. */
export const FULL_ENV: Partial<Env> = {
  TELEGRAM_BOT_TOKEN: FAKE_TG_TOKEN,
  TELEGRAM_BOT_USERNAME: 'nri_test_bot',
  GOOGLE_CLIENT_ID: 'google-client-id',
  GOOGLE_CLIENT_SECRET: ['fake', 'google', 'secret'].join('-'),
  DISCORD_CLIENT_ID: 'discord-client-id',
  DISCORD_CLIENT_SECRET: ['fake', 'discord', 'secret'].join('-'),
  BACKUP_S3_ENDPOINT: BACKUP_ENDPOINT,
  BACKUP_S3_BUCKET: 'backup-bucket',
  BACKUP_S3_ACCESS_KEY_ID: 'fake-backup-key-id',
  BACKUP_S3_SECRET_ACCESS_KEY: FAKE_S3_SECRET,
  AXIOM_DATASET: 'nri',
  AXIOM_URL: 'https://api.axiom.co',
  LOG_ARCHIVE_ENDPOINT: ARCHIVE_ENDPOINT,
  LOG_ARCHIVE_BUCKET: 'logs-bucket',
  LOG_ARCHIVE_ACCESS_KEY_ID: 'fake-archive-key-id',
  LOG_ARCHIVE_SECRET_ACCESS_KEY: FAKE_ARCHIVE_SECRET,
  LOG_ARCHIVE_PREFIX: 'logs',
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
    'acct.r2.cloudflarestorage.com/backup-bucket': () =>
      new Response(
        listXml([{ key: backupKey(Date.now() - 2 * 3_600_000), at: Date.now() - 2 * 3_600_000 }]),
      ),
    'api.axiom.co/': () => new Response('not found', { status: 404 }),
    's3.us-west-004.backblazeb2.com/logs-bucket': (url) =>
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
    'status.axiom.co/api/v2/status.json': () => json({ status: { indicator: 'none' } }),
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
