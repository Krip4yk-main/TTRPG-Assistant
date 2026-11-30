import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../../src/config/env.js';
import { logger } from '../../src/lib/logger.js';
import {
  HEALTH_POLL_LOCK_KEY,
  HEALTH_PROVIDERS_KEY,
  HEALTH_RESULTS_KEY,
  PROVIDER_REFRESH_MS,
} from '../../src/health/model.js';
import { pollOnce, runServiceCheck, startHealthPoller } from '../../src/health/poller.js';
import { SERVICES } from '../../src/health/registry.js';
import { closeDeps, testDeps } from '../helpers.js';
import {
  FAKE_ARCHIVE_SECRET,
  FAKE_S3_SECRET,
  FAKE_TG_TOKEN,
  FULL_ENV,
  backupKey,
  hang,
  listXml,
  slow,
  stubFetch,
  stubTls,
  type Handler,
} from './stubs.js';

const base = await testDeps();
const { redis } = base;

const envWith = (over: Partial<Env> = {}): Env => ({ ...base.env, ...FULL_ENV, ...over });

function deps(over: Partial<Env> = {}, routes: Record<string, Handler> = {}, tls = stubTls()) {
  const fetch = stubFetch(routes);
  return { env: envWith(over), redis, healthProbes: { fetch, tls }, fetch, tls };
}

beforeEach(async () => {
  await redis.flushdb();
  vi.spyOn(logger, 'warn').mockImplementation(() => logger);
  vi.spyOn(logger, 'info').mockImplementation(() => logger);
});
afterEach(() => vi.restoreAllMocks());

/**
 * Перший запис у хеш `key` падає, решта — справжні. Саме за ключем: записи результатів і статусів
 * провайдерів ідуть паралельно, і «перший-ліпший `hset`» щоразу інший.
 */
function failFirstWrite(key: string) {
  const real = redis.hset.bind(redis) as (...args: unknown[]) => Promise<number>;
  let failed = false;
  return vi.spyOn(redis, 'hset').mockImplementation((...args: unknown[]) => {
    if (args[0] === key && !failed) {
      failed = true;
      return Promise.reject(new Error('redis down'));
    }
    return real(...args);
  });
}
afterAll(async () => {
  await redis.flushdb();
  await closeDeps(base);
});

const TODAY = new Date().toISOString().slice(0, 10);

/** Сторінка ListObjectsV2 з `IsTruncated` і (за наявності) токеном продовження. */
const truncatedXml = (objects: { key: string; at: number }[], next: string | null): string =>
  listXml(objects).replace(
    '</ListBucketResult>',
    `<IsTruncated>true</IsTruncated>${next ? `<NextContinuationToken>${next}</NextContinuationToken>` : ''}</ListBucketResult>`,
  );

const POLLED = SERVICES.filter((s) => s.source === 'polled').map((s) => s.id);

describe('pollOnce: everything connected and healthy', () => {
  it('every polled service is ok and stored in Redis', async () => {
    const d = deps();
    const results = await pollOnce(d);
    expect(Object.keys(results).sort()).toEqual([...POLLED].sort());
    for (const id of POLLED) expect([id, results[id]!.status]).toEqual([id, 'ok']);
    const stored = await redis.hgetall(HEALTH_RESULTS_KEY);
    expect(Object.keys(stored).sort()).toEqual([...POLLED].sort());
    expect(results.backup!.message).toBe('last backup 2 h ago');
    expect(results.tls_certificate!.message).toMatch(/^certificate expires in (59|60) days$/);
  });

  it('never puts secrets or addresses into results', async () => {
    const d = deps({}, { 'discord.com/api/v10/gateway': () => new Response('x', { status: 503 }) });
    const text = JSON.stringify(await pollOnce(d));
    for (const leak of [
      FAKE_TG_TOKEN,
      FAKE_S3_SECRET,
      FAKE_ARCHIVE_SECRET,
      'cloudflarestorage',
      'frontend:8080',
      'nri.example',
      'http',
    ]) {
      expect(text).not.toContain(leak);
    }
  });

  it('refreshes provider status pages at most every 5 minutes', async () => {
    const d = deps();
    await pollOnce(d);
    await pollOnce(d);
    const pageCalls = d.fetch.calls.filter((c) => c.includes('status'));
    expect(pageCalls.sort()).toEqual(
      [
        'discordstatus.com/api/v2/status.json',
        'status.axiom.co/api/v2/status.json',
        'status.cloud.google.com/incidents.json',
        'www.cloudflarestatus.com/api/v2/status.json',
      ].sort(),
    );
    const providers = await redis.hgetall(HEALTH_PROVIDERS_KEY);
    // Backblaze — лише посилання (без машиночитного API): `unknown` без звернень.
    expect(JSON.parse(providers.backblaze!).status).toBe('unknown');
    expect(JSON.parse(providers.discord!).status).toBe('operational');

    vi.setSystemTime(Date.now() + PROVIDER_REFRESH_MS + 1000);
    await pollOnce(d);
    expect(d.fetch.calls.filter((c) => c === 'discordstatus.com/api/v2/status.json')).toHaveLength(
      2,
    );
  });

  it('maps statuspage indicators and open Google Cloud incidents', async () => {
    const d = deps(
      {},
      {
        'discordstatus.com/api/v2/status.json': () =>
          Response.json({ status: { indicator: 'critical' } }),
        'www.cloudflarestatus.com/api/v2/status.json': () =>
          Response.json({ status: { indicator: 'maintenance' } }),
        'status.axiom.co/api/v2/status.json': () => new Response('<html>', { status: 200 }),
        'status.cloud.google.com/incidents.json': () =>
          Response.json([{ end: null, severity: 'medium' }, { severity: 'low' }]),
      },
    );
    await pollOnce(d);
    const p = await redis.hgetall(HEALTH_PROVIDERS_KEY);
    expect(JSON.parse(p.discord!).status).toBe('major_outage');
    expect(JSON.parse(p.cloudflare!).status).toBe('maintenance');
    expect(JSON.parse(p.axiom!).status).toBe('unknown');
    expect(JSON.parse(p.google_cloud!).status).toBe('partial_outage');
  });
});

describe('not_configured — explicit rule per service, no network at all', () => {
  const NOTHING: Partial<Env> = {
    TELEGRAM_BOT_TOKEN: undefined,
    TELEGRAM_BOT_USERNAME: undefined,
    GOOGLE_CLIENT_ID: undefined,
    GOOGLE_CLIENT_SECRET: undefined,
    DISCORD_CLIENT_ID: undefined,
    DISCORD_CLIENT_SECRET: undefined,
    BACKUP_S3_ENDPOINT: undefined,
    BACKUP_S3_BUCKET: undefined,
    BACKUP_S3_ACCESS_KEY_ID: undefined,
    BACKUP_S3_SECRET_ACCESS_KEY: undefined,
    AXIOM_DATASET: undefined,
    LOG_ARCHIVE_ENDPOINT: undefined,
    LOG_ARCHIVE_BUCKET: undefined,
    LOG_ARCHIVE_ACCESS_KEY_ID: undefined,
    LOG_ARCHIVE_SECRET_ACCESS_KEY: undefined,
    PUBLIC_BASE_URL: 'http://localhost:4200',
    CLOUDFLARE_PROXIED: false,
    HEALTH_FRONTEND_URL: undefined,
  };

  it('with no keys only internet_outbound is checked; status pages are not polled', async () => {
    const d = deps(NOTHING);
    const results = await pollOnce(d);
    for (const id of POLLED) {
      expect([id, results[id]!.status]).toEqual([
        id,
        id === 'internet_outbound' ? 'ok' : 'not_configured',
      ]);
    }
    expect(d.fetch.calls).toEqual(['www.gstatic.com/generate_204']);
    expect(d.tls.calls).toBe(0);
    expect(await redis.hlen(HEALTH_PROVIDERS_KEY)).toBe(0);
  });

  // Кожен рядок: сервіс і зміна env, що робить його «не підключеним» (решта підключено).
  const RULES: [string, Partial<Env>][] = [
    ['telegram_bot_api', { TELEGRAM_BOT_TOKEN: undefined }],
    ['telegram_bot_api', { TELEGRAM_BOT_USERNAME: undefined }],
    ['telegram_login_widget', { TELEGRAM_BOT_USERNAME: undefined }],
    ['telegram_login_widget', { TELEGRAM_BOT_TOKEN: undefined }],
    ['google_oauth', { GOOGLE_CLIENT_ID: undefined }],
    ['google_oauth', { GOOGLE_CLIENT_SECRET: undefined }],
    ['discord_api', { DISCORD_CLIENT_ID: undefined }],
    ['discord_api', { DISCORD_CLIENT_SECRET: undefined }],
    [
      'avatar_cdns',
      {
        TELEGRAM_BOT_TOKEN: undefined,
        GOOGLE_CLIENT_SECRET: undefined,
        DISCORD_CLIENT_SECRET: undefined,
      },
    ],
    ['backup_storage', { BACKUP_S3_SECRET_ACCESS_KEY: undefined }],
    ['backup_storage', { BACKUP_S3_ENDPOINT: undefined }],
    ['backup', { BACKUP_S3_BUCKET: undefined }],
    ['backup', { BACKUP_S3_ACCESS_KEY_ID: undefined }],
    ['logs_axiom', { AXIOM_DATASET: undefined }],
    ['logs_archive', { LOG_ARCHIVE_BUCKET: undefined }],
    ['logs_archive', { LOG_ARCHIVE_SECRET_ACCESS_KEY: undefined }],
    ['tls_certificate', { PUBLIC_BASE_URL: 'http://localhost:4200' }],
    ['dns_public', { PUBLIC_BASE_URL: 'http://localhost:4200' }],
    ['cloudflare', { CLOUDFLARE_PROXIED: false }],
    ['cloudflare', { PUBLIC_BASE_URL: 'http://localhost:4200' }],
    ['frontend', { HEALTH_FRONTEND_URL: undefined }],
  ];
  it.each(RULES)('%s → not_configured when %o', async (id, over) => {
    const d = deps(over);
    const res = await runServiceCheck(d, id);
    expect(res!.status).toBe('not_configured');
    expect(res!.latencyMs).toBeNull();
  });

  it('telegram login by OpenID: discovery instead of the widget script', async () => {
    const d = deps(
      { TELEGRAM_BOT_USERNAME: undefined, TELEGRAM_CLIENT_ID: '1', TELEGRAM_CLIENT_SECRET: 'x' },
      { 'oauth.telegram.org/.well-known/openid-configuration': () => new Response('{}') },
    );
    expect((await runServiceCheck(d, 'telegram_login_widget'))!.status).toBe('ok');
    expect(d.fetch.calls).toEqual(['oauth.telegram.org/.well-known/openid-configuration']);
  });

  it('avatar_cdns checks only the CDNs of connected login providers', async () => {
    const d = deps({ GOOGLE_CLIENT_ID: undefined, TELEGRAM_BOT_TOKEN: undefined });
    expect((await runServiceCheck(d, 'avatar_cdns'))!.status).toBe('ok');
    expect(d.fetch.calls).toEqual(['cdn.discordapp.com/']);
  });

  it('every registry entry has an explicit isConfigured rule and polled ones a check', () => {
    for (const s of SERVICES) {
      expect(typeof s.isConfigured).toBe('function');
      if (s.source === 'polled') expect(typeof s.check).toBe('function');
    }
    expect(new Set(SERVICES.map((s) => s.id)).size).toBe(SERVICES.length);
  });

  it('live services are not run by runServiceCheck', async () => {
    for (const id of ['mysql', 'redis', 'worker', 'bot']) {
      expect(await runServiceCheck(deps(), id)).toBeNull();
    }
    expect(await runServiceCheck(deps(), 'nope')).toBeNull();
  });
});

const status =
  (code: number, body: string | null = null): Handler =>
  () =>
    new Response(body, { status: code });
const netFail: Handler = () => {
  throw new TypeError('fetch failed');
};

describe('per-service failure statuses', () => {
  const CASES: [string, Record<string, Handler>, string, string | RegExp | null][] = [
    [
      'telegram_bot_api',
      { [`api.telegram.org/bot${FAKE_TG_TOKEN}/getMe`]: status(401) },
      'down',
      'token rejected',
    ],
    [
      'telegram_bot_api',
      { [`api.telegram.org/bot${FAKE_TG_TOKEN}/getMe`]: status(429) },
      'degraded',
      'rate limited',
    ],
    [
      'telegram_bot_api',
      { [`api.telegram.org/bot${FAKE_TG_TOKEN}/getMe`]: netFail },
      'down',
      'connection failed',
    ],
    [
      'telegram_bot_api',
      { [`api.telegram.org/bot${FAKE_TG_TOKEN}/getMe`]: status(502) },
      'down',
      'HTTP 502',
    ],
    [
      'telegram_login_widget',
      { 'telegram.org/js/telegram-widget.js': status(404) },
      'down',
      'HTTP 404',
    ],
    [
      'google_oauth',
      { 'accounts.google.com/.well-known/openid-configuration': status(200, '{}') },
      'down',
      'discovery document invalid',
    ],
    [
      'google_oauth',
      { 'oauth2.googleapis.com/token': netFail },
      'down',
      'token endpoint unreachable',
    ],
    [
      'google_oauth',
      { 'oauth2.googleapis.com/token': status(503) },
      'degraded',
      'token endpoint error',
    ],
    ['discord_api', { 'discord.com/api/v10/gateway': status(429) }, 'degraded', 'rate limited'],
    [
      'discord_api',
      { 'discord.com/api/v10/gateway': status(200, 'not json') },
      'down',
      /unexpected response/,
    ],
    ['avatar_cdns', { 'cdn.discordapp.com/': netFail }, 'degraded', 'unreachable: discord'],
    [
      'avatar_cdns',
      {
        'cdn.discordapp.com/': netFail,
        'lh3.googleusercontent.com/': status(500),
        't.me/': netFail,
      },
      'down',
      'unreachable: discord, google, telegram',
    ],
    [
      'backup_storage',
      { 'acct.r2.cloudflarestorage.com/backup-bucket': status(403) },
      'down',
      'access denied',
    ],
    [
      'backup_storage',
      { 'acct.r2.cloudflarestorage.com/backup-bucket': status(404) },
      'down',
      'bucket not found',
    ],
    [
      'backup_storage',
      { 'acct.r2.cloudflarestorage.com/backup-bucket': netFail },
      'down',
      'connection failed',
    ],
    [
      'backup',
      { 'acct.r2.cloudflarestorage.com/backup-bucket': status(403) },
      'unknown',
      'backup storage unavailable',
    ],
    [
      'backup',
      { 'acct.r2.cloudflarestorage.com/backup-bucket': () => new Response(listXml([])) },
      'stale',
      'no backups found',
    ],
    [
      'backup',
      {
        'acct.r2.cloudflarestorage.com/backup-bucket': () => {
          const at = Date.now() - 27 * 3_600_000;
          return new Response(listXml([{ key: backupKey(at), at }]));
        },
      },
      'stale',
      'last backup 27 h ago',
    ],
    ['logs_axiom', { 'api.axiom.co/': status(503) }, 'down', 'HTTP 503'],
    ['logs_axiom', { 'api.axiom.co/': netFail }, 'down', 'connection failed'],
    [
      'logs_archive',
      { 's3.us-west-004.backblazeb2.com/logs-bucket': status(403) },
      'down',
      'access denied',
    ],
    [
      'logs_archive',
      { 's3.us-west-004.backblazeb2.com/logs-bucket': () => new Response(listXml([])) },
      'stale',
      'no uploads in the last 3 days',
    ],
    [
      // Тихий інстанс: Vector вивантажує лише коли є рядки — кілька годин без файлів не `stale`.
      'logs_archive',
      {
        's3.us-west-004.backblazeb2.com/logs-bucket': () =>
          new Response(listXml([{ key: 'logs/x.log.gz', at: Date.now() - 20.5 * 3_600_000 }])),
      },
      'ok',
      'last upload 20 h ago',
    ],
    [
      'logs_archive',
      {
        's3.us-west-004.backblazeb2.com/logs-bucket': (url) =>
          new Response(
            url.searchParams.get('prefix')?.includes(TODAY)
              ? listXml([])
              : listXml([{ key: 'logs/x.log.gz', at: Date.now() - 27.5 * 3_600_000 }]),
          ),
      },
      'stale',
      'last upload 27 h ago',
    ],
    [
      // Сьогодні порожньо, а перелік учорашнього дня не вдався — не мовчимо.
      'logs_archive',
      {
        's3.us-west-004.backblazeb2.com/logs-bucket': (url) =>
          url.searchParams.get('prefix')?.includes(TODAY)
            ? new Response(listXml([]))
            : new Response('oops', { status: 500 }),
      },
      'degraded',
      'archive listing partly failed',
    ],
    [
      'logs_archive',
      {
        's3.us-west-004.backblazeb2.com/logs-bucket': () =>
          new Response(truncatedXml([{ key: 'logs/x.log.gz', at: Date.now() - 60_000 }], null)),
      },
      'unknown',
      'archive listing truncated',
    ],
    [
      'backup',
      {
        'acct.r2.cloudflarestorage.com/backup-bucket': () => {
          const at = Date.now() - 3_600_000;
          return new Response(truncatedXml([{ key: backupKey(at), at }], 'page-2'));
        },
      },
      'unknown',
      'backup listing truncated',
    ],
    [
      'google_oauth',
      {
        'accounts.google.com/.well-known/openid-configuration': () =>
          Response.json({ token_endpoint: 'https://oauth2.evil.example/token' }),
      },
      'degraded',
      'unexpected token endpoint',
    ],
    [
      'google_oauth',
      {
        'accounts.google.com/.well-known/openid-configuration': () =>
          Response.json({ token_endpoint: 'https://notgoogleapis.com/token' }),
      },
      'degraded',
      'unexpected token endpoint',
    ],
    ['dns_public', { 'nri.example/api/health/live': netFail }, 'down', 'connection failed'],
    ['dns_public', { 'nri.example/api/health/live': status(502) }, 'down', 'HTTP 502'],
    [
      'cloudflare',
      { 'nri.example/cdn-cgi/trace': status(404) },
      'degraded',
      'domain not served via cloudflare',
    ],
    ['cloudflare', { 'nri.example/cdn-cgi/trace': netFail }, 'down', 'connection failed'],
    ['internet_outbound', { 'www.gstatic.com/generate_204': netFail }, 'down', 'connection failed'],
    ['frontend', { 'frontend:8080/': status(502) }, 'down', 'HTTP 502'],
    ['frontend', { 'frontend:8080/': netFail }, 'down', 'connection failed'],
  ];
  it.each(CASES)('%s: %o → %s', async (id, routes, expected, message) => {
    const res = await runServiceCheck(deps({}, routes), id);
    expect(res!.status).toBe(expected);
    if (message instanceof RegExp) expect(res!.message).toMatch(message);
    else expect(res!.message).toBe(message);
  });

  it('a slow response (over 1.5 s) is degraded', async () => {
    const d = deps(
      {},
      { 'discord.com/api/v10/gateway': slow(1600, () => Response.json({ url: 'wss://x' })) },
    );
    const res = await runServiceCheck(d, 'discord_api');
    expect(res!.status).toBe('degraded');
    expect(res!.message).toMatch(/^slow response \(16\d\d ms\)$/);
    expect(res!.latencyMs).toBeGreaterThanOrEqual(1600);
  });

  it('a hanging service is cut off after 3 s as down/timeout', async () => {
    const started = performance.now();
    const res = await runServiceCheck(
      deps({}, { 'discord.com/api/v10/gateway': hang }),
      'discord_api',
    );
    const took = performance.now() - started;
    expect(res!.status).toBe('down');
    expect(res!.message).toBe('timeout');
    expect(took).toBeGreaterThanOrEqual(2900);
    expect(took).toBeLessThan(4500);
  });

  describe('tls_certificate', () => {
    const DAY = 86_400_000;
    it.each([
      [
        { authorized: true, errorCode: null, validTo: Date.now() + 10 * DAY + 3_600_000 },
        'degraded',
        'certificate expires in 10 days',
      ],
      [
        { authorized: false, errorCode: 'CERT_HAS_EXPIRED', validTo: Date.now() - DAY },
        'down',
        'certificate expired',
      ],
      [
        {
          authorized: false,
          errorCode: 'ERR_TLS_CERT_ALTNAME_INVALID',
          validTo: Date.now() + 90 * DAY,
        },
        'down',
        'certificate invalid',
      ],
      [{ authorized: true, errorCode: null, validTo: null }, 'down', 'certificate invalid'],
    ] as const)('%o → %s', async (info, expected, message) => {
      const res = await runServiceCheck(
        deps(
          {},
          {},
          stubTls(() => ({ ...info })),
        ),
        'tls_certificate',
      );
      expect([res!.status, res!.message]).toEqual([expected, message]);
    });

    it('connection failure → down', async () => {
      const tls = stubTls(() => Promise.reject(new Error('ECONNREFUSED nri.example')));
      const res = await runServiceCheck(deps({}, {}, tls), 'tls_certificate');
      expect([res!.status, res!.message]).toEqual(['down', 'connection failed']);
    });
  });
});

describe('startHealthPoller', () => {
  it('polls right away and skips the round when another instance holds the lock', async () => {
    const d = deps();
    const poller = startHealthPoller(d, { everyMs: 60_000 });
    await vi.waitFor(async () => expect(await redis.hlen(HEALTH_RESULTS_KEY)).toBe(POLLED.length));
    await poller.stop();
    expect(await redis.get(HEALTH_POLL_LOCK_KEY)).not.toBeNull();

    // Лок інстансу A ще діє → інстанс B раунд не робить.
    await redis.del(HEALTH_RESULTS_KEY);
    const other = deps();
    const second = startHealthPoller(other, { everyMs: 60_000 });
    await new Promise((r) => setTimeout(r, 100));
    await second.stop();
    expect(other.fetch.calls).toEqual([]);
    expect(await redis.hlen(HEALTH_RESULTS_KEY)).toBe(0);
  });
});

describe('poller hardening (Task 2)', () => {
  it('the round lock lives at least everyMs, so no instance polls again sooner', async () => {
    const poller = startHealthPoller(deps(), { everyMs: 60_000 });
    await vi.waitFor(async () => expect(await redis.hlen(HEALTH_RESULTS_KEY)).toBe(POLLED.length));
    await poller.stop();
    const ttl = await redis.pttl(HEALTH_POLL_LOCK_KEY);
    expect(ttl).toBeGreaterThan(59_000);
    expect(ttl).toBeLessThanOrEqual(60_000);
  });

  it('keeps rescheduling when a round rejects (e.g. Redis write fails)', async () => {
    const d = deps();
    const hset = failFirstWrite(HEALTH_RESULTS_KEY);
    const err = vi.spyOn(logger, 'error').mockImplementation(() => logger);
    const rounds: number[] = [];
    const poller = startHealthPoller(d, {
      everyMs: 1_000,
      onRound: async () => {
        rounds.push(Date.now());
      },
    });
    // Перший раунд упав (onRound не викликано), другий — після перепланування — пройшов.
    await vi.waitFor(() => expect(rounds.length).toBeGreaterThanOrEqual(1), { timeout: 4_000 });
    await poller.stop();
    expect(err).toHaveBeenCalledWith(expect.anything(), 'health poller error');
    expect(hset.mock.calls.length).toBeGreaterThan(POLLED.length);
  });

  it('a failed provider status write does not fail the round', async () => {
    failFirstWrite(HEALTH_PROVIDERS_KEY);
    const err = vi.spyOn(logger, 'error').mockImplementation(() => logger);
    const onRound = vi.fn(async () => {});
    const poller = startHealthPoller(deps(), { everyMs: 60_000, onRound });
    await vi.waitFor(() => expect(onRound).toHaveBeenCalledTimes(1));
    await poller.stop();
    expect(err).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(
      expect.anything(),
      'health: provider status refresh failed',
    );
    expect(await redis.hlen(HEALTH_RESULTS_KEY)).toBe(POLLED.length);
  });

  it('a check that throws gives unknown / check failed', async () => {
    const def = SERVICES.find((s) => s.id === 'discord_api')!;
    vi.spyOn(def, 'check').mockRejectedValueOnce(new Error('boom https://secret.example'));
    const res = await runServiceCheck(deps(), 'discord_api');
    expect([res!.status, res!.message]).toEqual(['unknown', 'check failed']);
  });

  it('S3 listing follows the continuation token (newest backup on page 2)', async () => {
    const oldAt = Date.now() - 20 * 86_400_000;
    const newAt = Date.now() - 3_600_000;
    const seen: (string | null)[] = [];
    const d = deps(
      {},
      {
        'acct.r2.cloudflarestorage.com/backup-bucket': (url) => {
          const token = url.searchParams.get('continuation-token');
          seen.push(token);
          return new Response(
            token === 'next/page+2'
              ? listXml([{ key: backupKey(newAt), at: newAt }])
              : truncatedXml([{ key: backupKey(oldAt), at: oldAt }], 'next/page+2'),
          );
        },
      },
    );
    const res = await runServiceCheck(d, 'backup');
    expect([res!.status, res!.message]).toEqual(['ok', 'last backup 1 h ago']);
    expect(seen).toEqual([null, 'next/page+2']);
  });

  it('the global test clock is back near TEST_NOW after a test moved it', () => {
    // `vi.setSystemTime` у тестах вище (провайдери, `slow`) скидає test/setup/clock.ts після
    // кожного тесту — тут годинник знову коло TEST_NOW, а не зсунутий.
    expect(Math.abs(Date.now() - Date.parse('2026-11-23T10:00:00.000Z'))).toBeLessThan(10 * 60_000);
  });
});
