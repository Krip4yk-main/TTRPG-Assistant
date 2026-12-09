import { randomBytes } from 'node:crypto';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { healthServicesResponseSchema } from '@nri/shared';
import { createApp, type AppDeps } from '../../src/app.js';
import type { Env } from '../../src/config/env.js';
import { logger } from '../../src/lib/logger.js';
import { writeWorkerProgress } from '../../src/jobs/liveness.js';
import {
  BOT_HEARTBEAT_KEY,
  HEALTH_PROVIDERS_KEY,
  HEALTH_RESULTS_KEY,
  POLLED_RESULT_MAX_AGE_MS,
} from '../../src/health/model.js';
import { pollOnce } from '../../src/health/poller.js';
import { SERVICES } from '../../src/health/registry.js';
import { HEALTH_AUTH_FAIL_MAX } from '../../src/health/auth.js';
import { closeDeps, testDeps } from '../helpers.js';
import { FAKE_S3_SECRET, FAKE_TG_TOKEN, FULL_ENV, stubFetch, stubTls } from './stubs.js';

const HEALTH_TOKEN = randomBytes(24).toString('hex');
const base = await testDeps();
const { redis } = base;
const INTERNAL_KEY = base.env.INTERNAL_API_KEY;

function app(over: Partial<Env> = {}, extra: Partial<AppDeps> = {}) {
  const fetch = stubFetch();
  const env: Env = { ...base.env, ...FULL_ENV, HEALTH_TOKEN, ...over };
  const deps: AppDeps = { ...base, env, healthProbes: { fetch, tls: stubTls() }, ...extra };
  return { app: createApp(deps), deps, fetch };
}

const auth = (t = HEALTH_TOKEN) => ({ Authorization: `Bearer ${t}` });

beforeEach(async () => {
  await redis.flushdb();
  await writeWorkerProgress(redis);
  vi.spyOn(logger, 'error').mockImplementation(() => logger);
  vi.spyOn(logger, 'warn').mockImplementation(() => logger);
  vi.spyOn(logger, 'info').mockImplementation(() => logger);
});
afterEach(() => vi.restoreAllMocks());
afterAll(async () => {
  await redis.flushdb();
  await closeDeps(base);
});

describe('GET /api/health/services — access', () => {
  it('is 404 when HEALTH_TOKEN is not set', async () => {
    const res = await request(app({ HEALTH_TOKEN: undefined }).app)
      .get('/api/health/services')
      .set(auth());
    expect(res.status).toBe(404);
  });

  it('is 401 without a token, with a wrong one or a wrong scheme', async () => {
    const { app: a } = app();
    for (const headers of [
      {},
      auth('wrong'),
      auth(`${HEALTH_TOKEN}x`),
      auth(HEALTH_TOKEN.slice(0, -1)),
      { Authorization: `Basic ${HEALTH_TOKEN}` },
      { Authorization: HEALTH_TOKEN },
      { Authorization: 'Bearer ' },
    ]) {
      const res = await request(a).get('/api/health/services').set(headers);
      expect(res.status).toBe(401);
      expect(res.headers['www-authenticate']).toBe('Bearer');
      expect(JSON.stringify(res.body)).not.toContain('mysql');
    }
  });

  it('is 200 with the token, not cached, no cookies', async () => {
    const res = await request(app().app).get('/api/health/services').set(auth());
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['set-cookie']).toBeUndefined();
  });
});

describe('GET /api/health/services — failed-attempt limit', () => {
  it('after 30 failed attempts from one IP even the right token gets 429; successes do not count', async () => {
    const { app: a } = app();
    // Успішні запити ліміт не вичерпують.
    for (let i = 0; i < 5; i++) {
      expect((await request(a).get('/api/health/services').set(auth())).status).toBe(200);
    }
    for (let i = 0; i < HEALTH_AUTH_FAIL_MAX; i++) {
      expect((await request(a).get('/api/health/services').set(auth('wrong'))).status).toBe(401);
    }
    const blocked = await request(a).get('/api/health/services').set(auth('wrong'));
    expect(blocked.status).toBe(429);
    expect((await request(a).get('/api/health/services').set(auth())).status).toBe(429);
    // `/api/health` цим лімітом не зачеплений.
    expect((await request(a).get('/api/health')).status).toBe(200);
  });
});

describe('GET /api/health/services — Redis outage', () => {
  it('an authorised request still gets 200 (limiter store fails open), a wrong token 401', async () => {
    const down = () => Promise.reject(new Error('Connection is closed.'));
    for (const cmd of ['call', 'get', 'hget', 'hgetall', 'ping', 'set', 'eval', 'incr'] as const) {
      vi.spyOn(redis, cmd).mockImplementation(down as never);
    }
    const { app: a } = app();
    const res = await request(a).get('/api/health/services').set(auth());
    expect(res.status).toBe(200);
    const body = healthServicesResponseSchema.parse(res.body);
    expect(body.status).toBe('down');
    expect(body.services.find((s) => s.id === 'redis')!.status).toBe('down');
    expect((await request(a).get('/api/health/services').set(auth('wrong'))).status).toBe(401);
  });
});

describe('GET /api/health/services — body', () => {
  it('matches the shared schema, lists every registry service in order', async () => {
    const res = await request(app().app).get('/api/health/services').set(auth());
    const body = healthServicesResponseSchema.parse(res.body);
    expect(body.schemaVersion).toBe(1);
    expect(body.env).toBe('local');
    expect(body.version).toMatch(/\S/);
    expect(body.services.map((s) => s.id)).toEqual(SERVICES.map((s) => s.id));
    const mysql = body.services.find((s) => s.id === 'mysql')!;
    expect(mysql).toMatchObject({ kind: 'internal', required: true, status: 'ok', message: null });
    expect(mysql.latencyMs).toEqual(expect.any(Number));
  });

  it('before the first poll, polled services are unknown; the endpoint itself never calls out', async () => {
    const { app: a, fetch } = app();
    const res = await request(a).get('/api/health/services').set(auth());
    const byId = Object.fromEntries(
      (
        res.body.services as {
          id: string;
          status: string;
          checkedAt: string | null;
          message: string | null;
        }[]
      ).map((s) => [s.id, s]),
    ) as Record<string, { status: string; checkedAt: string | null; message: string | null }>;
    for (const s of SERVICES.filter((d) => d.source === 'polled')) {
      expect([s.id, byId[s.id]!.status, byId[s.id]!.checkedAt]).toEqual([s.id, 'unknown', null]);
    }
    expect(byId.discord_api!.message).toBe('not checked yet');
    expect(fetch.calls).toEqual([]);
    // unknown не погіршує загальний статус; бот без сигналу життя — `down` → degraded.
    expect(res.body.status).toBe('degraded');
  });

  it('after a poll shows results and provider status; overall ok', async () => {
    const { app: a, deps } = app();
    await pollOnce(deps);
    await request(a)
      .post('/api/internal/bot/heartbeat')
      .set('x-internal-key', INTERNAL_KEY)
      .expect(204);
    const res = await request(a).get('/api/health/services').set(auth());
    expect(res.body.status).toBe('ok');
    for (const s of res.body.services as { id: string; status: string }[]) {
      expect([s.id, s.status]).toEqual([s.id, 'ok']);
    }
    const discord = (res.body.services as { id: string; provider?: unknown }[]).find(
      (s) => s.id === 'discord_api',
    )!;
    expect(discord.provider).toEqual({
      status: 'operational',
      url: 'https://discordstatus.com',
      checkedAt: expect.any(String),
    });
    const ids = (res.body.services as { id: string; provider?: { url: string } }[])
      .filter((s) => s.provider)
      .map((s) => [s.id, s.provider!.url]);
    expect(ids).toEqual([
      ['google_oauth', 'https://status.cloud.google.com'],
      ['discord_api', 'https://discordstatus.com'],
      ['backup_storage', 'https://www.cloudflarestatus.com'],
      ['logs_archive', 'https://www.cloudflarestatus.com'],
      ['cloudflare', 'https://www.cloudflarestatus.com'],
    ]);
    // Telegram офіційної сторінки статусу не має.
    const tg = (res.body.services as { id: string; provider?: unknown }[]).find(
      (s) => s.id === 'telegram_bot_api',
    )!;
    expect(tg.provider).toBeUndefined();
  });

  it('not_configured services do not degrade the overall status and carry no provider', async () => {
    const none: Partial<Env> = {
      TELEGRAM_BOT_TOKEN: undefined,
      DISCORD_CLIENT_SECRET: undefined,
      GOOGLE_CLIENT_SECRET: undefined,
      R2_ACCOUNT_ID: undefined,
      PUBLIC_BASE_URL: 'http://localhost:4200',
      HEALTH_FRONTEND_URL: undefined,
    };
    const { app: a, deps } = app(none);
    await pollOnce(deps);
    const res = await request(a).get('/api/health/services').set(auth());
    expect(res.body.status).toBe('ok');
    for (const s of res.body.services as { id: string; status: string; provider?: unknown }[]) {
      const expected = ['mysql', 'redis', 'worker', 'internet_outbound'].includes(s.id)
        ? 'ok'
        : 'not_configured';
      expect([s.id, s.status]).toEqual([s.id, expected]);
      expect(s.provider).toBeUndefined();
    }
  });

  it('the log archive is left out while not configured (prod keeps logs in Loki); other services stay', async () => {
    const { app: a, deps } = app({ R2_LOGS_BUCKET: undefined });
    await pollOnce(deps);
    const res = await request(a).get('/api/health/services').set(auth());
    const ids = (res.body.services as { id: string }[]).map((s) => s.id);
    expect(ids).not.toContain('logs_archive');
    expect(ids).toContain('backup_storage');
  });

  it('required service failure → overall down, still HTTP 200', async () => {
    const broken = {
      execute: () => Promise.reject(new Error('db gone')),
    } as unknown as AppDeps['db'];
    const res = await request(app({}, { db: broken }).app)
      .get('/api/health/services')
      .set(auth());
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('down');
    const mysql = (res.body.services as { id: string; status: string; message: string }[]).find(
      (s) => s.id === 'mysql',
    )!;
    expect([mysql.status, mysql.message]).toEqual(['down', 'error']);
    expect(JSON.stringify(res.body)).not.toContain('db gone');
  });

  it('optional service down → degraded; provider outage is mentioned in the message', async () => {
    const { app: a, deps } = app();
    const fetch = stubFetch({
      'discord.com/api/v10/gateway': () => new Response(null, { status: 503 }),
      'discordstatus.com/api/v2/status.json': () =>
        Response.json({ status: { indicator: 'critical' } }),
    });
    await pollOnce({ ...deps, healthProbes: { fetch, tls: stubTls() } });
    await request(a).post('/api/internal/bot/heartbeat').set('x-internal-key', INTERNAL_KEY);
    const res = await request(a).get('/api/health/services').set(auth());
    expect(res.body.status).toBe('degraded');
    const discord = (res.body.services as { id: string; status: string; message: string }[]).find(
      (s) => s.id === 'discord_api',
    )!;
    expect(discord.status).toBe('down');
    expect(discord.message).toBe('HTTP 503; provider reports major_outage');
  });

  it('outdated poll results (poller stopped) become unknown', async () => {
    const { app: a, deps } = app();
    await pollOnce(deps);
    vi.setSystemTime(Date.now() + POLLED_RESULT_MAX_AGE_MS + 1000);
    await writeWorkerProgress(redis);
    const res = await request(a).get('/api/health/services').set(auth());
    const discord = (res.body.services as { id: string; status: string; message: string }[]).find(
      (s) => s.id === 'discord_api',
    )!;
    expect([discord.status, discord.message]).toEqual(['unknown', 'check result outdated']);
  });

  it('never exposes secrets, tokens or internal addresses', async () => {
    const { app: a, deps } = app();
    await pollOnce(deps);
    const res = await request(a).get('/api/health/services').set(auth());
    const text = JSON.stringify(res.body);
    for (const leak of [
      HEALTH_TOKEN,
      FAKE_TG_TOKEN,
      FAKE_S3_SECRET,
      INTERNAL_KEY,
      'frontend:8080',
      'cloudflarestorage',
      'r2.cloudflarestorage',
      'redis://',
      'mysql://',
    ]) {
      expect(text).not.toContain(leak);
    }
  });

  it('corrupt Redis entries are treated as missing', async () => {
    await redis.hset(HEALTH_RESULTS_KEY, 'discord_api', '{nope');
    await redis.hset(HEALTH_PROVIDERS_KEY, 'discord', '{nope');
    const res = await request(app().app).get('/api/health/services').set(auth());
    expect(res.status).toBe(200);
    const discord = (
      res.body.services as { id: string; status: string; provider: { status: string } }[]
    ).find((s) => s.id === 'discord_api')!;
    expect(discord.status).toBe('unknown');
    expect(discord.provider.status).toBe('unknown');
  });
});

describe('bot heartbeat', () => {
  const botOf = async (a: ReturnType<typeof app>['app']) => {
    const res = await request(a).get('/api/health/services').set(auth());
    return (res.body.services as { id: string; status: string; message: string | null }[]).find(
      (s) => s.id === 'bot',
    )!;
  };

  it('requires the internal key', async () => {
    const { app: a } = app();
    expect((await request(a).post('/api/internal/bot/heartbeat')).status).toBe(401);
    expect(await redis.exists(BOT_HEARTBEAT_KEY)).toBe(0);
  });

  it('fresh heartbeat → ok; none → down; older than 90 s → down', async () => {
    const { app: a } = app();
    expect(await botOf(a)).toMatchObject({ status: 'down', message: 'no heartbeat received' });

    await request(a)
      .post('/api/internal/bot/heartbeat')
      .set('x-internal-key', INTERNAL_KEY)
      .expect(204);
    expect(await redis.ttl(BOT_HEARTBEAT_KEY)).toBeGreaterThan(0);
    expect(await botOf(a)).toMatchObject({ status: 'ok', message: null });

    vi.setSystemTime(Date.now() + 120_000);
    await writeWorkerProgress(redis);
    const late = await botOf(a);
    expect(late.status).toBe('down');
    expect(late.message).toMatch(/^no heartbeat for 12\d s$/);
  });

  it('no TELEGRAM_BOT_TOKEN → not_configured', async () => {
    expect(await botOf(app({ TELEGRAM_BOT_TOKEN: undefined }).app)).toMatchObject({
      status: 'not_configured',
    });
  });
});

describe('GET /api/health is unchanged', () => {
  it('keeps its fields and does not depend on external services', async () => {
    const { app: a, fetch } = app();
    const res = await request(a).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true, db: 'ok', redis: 'ok', worker: 'ok' });
    expect(fetch.calls).toEqual([]);
  });
});
