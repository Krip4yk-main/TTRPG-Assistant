import { randomBytes } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { io as connect, type Socket } from 'socket.io-client';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import {
  HEALTH_CHANGED_EVENT,
  HEALTH_SNAPSHOT_EVENT,
  healthServicesResponseSchema,
  type HealthChangedEvent,
  type HealthServicesResponse,
} from '@nri/shared';
import type { AppDeps } from '../../src/app.js';
import { createApp } from '../../src/app.js';
import { createSession } from '../../src/auth/session.service.js';
import { createServer } from 'node:http';
import { attachRealtime } from '../../src/realtime/socket.js';
import { logger } from '../../src/lib/logger.js';
import { writeWorkerProgress } from '../../src/jobs/liveness.js';
import { HEALTH_AUTH_FAIL_MAX } from '../../src/health/auth.js';
import type { HealthMonitor } from '../../src/health/monitor.js';
import { handshakeIp } from '../../src/realtime/health-namespace.js';
import { notifications, telegramOutbox } from '../../src/db/schema/index.js';
import { closeDeps, createUser, resetDb, testDeps } from '../helpers.js';
import { FULL_ENV, stubFetch, stubTls } from './stubs.js';

const HEALTH_TOKEN = randomBytes(24).toString('hex');

// Одні з'єднання з БД/Redis на файл (як інші тести health): закриття посеред асинхронної
// ініціалізації сховищ лімітів давало б «Connection is closed».
const base = await testDeps();
let deps: AppDeps;
let server: Server | null = null;
let url: string;
const clients: Socket[] = [];

beforeEach(async () => {
  await resetDb(base.db);
  await base.redis.flushdb();
  await writeWorkerProgress(base.redis);
  deps = {
    ...base,
    env: { ...base.env, ...FULL_ENV, PUBLIC_BASE_URL: base.env.PUBLIC_BASE_URL, HEALTH_TOKEN },
    healthProbes: { fetch: stubFetch(), tls: stubTls() },
  };
  vi.spyOn(logger, 'warn').mockImplementation(() => logger);
  vi.spyOn(logger, 'error').mockImplementation(() => logger);
});

afterEach(async () => {
  for (const c of clients.splice(0)) c.close();
  if (server) {
    await deps.realtime?.close();
    if (server.listening) await new Promise<void>((r) => server!.close(() => r()));
    server = null;
  }
  vi.restoreAllMocks();
});

afterAll(async () => {
  await base.redis.flushdb();
  await closeDeps(base);
});

async function start(opts: { maxClients?: number } = {}): Promise<void> {
  // Як createHttpServer, але з налаштовуваною межею підписників `/health`.
  server = createServer(createApp(deps));
  deps.realtime = attachRealtime(server, deps, {
    ...(opts.maxClients !== undefined ? { healthMaxClients: opts.maxClients } : {}),
  });
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

function client(
  opts: { token?: string; headers?: Record<string, string>; ns?: string } = {},
): Socket {
  const c = connect(`${url}${opts.ns ?? '/health'}`, {
    transports: ['websocket'],
    reconnection: false,
    ...(opts.token !== undefined ? { auth: { token: opts.token } } : {}),
    extraHeaders: opts.headers ?? {},
  });
  clients.push(c);
  return c;
}

const waitFor = <T>(c: Socket, ev: string) => new Promise<T>((r) => c.once(ev, r));

describe('WebSocket /health — access', () => {
  it('is not mounted when HEALTH_TOKEN is unset', async () => {
    deps.env = { ...deps.env, HEALTH_TOKEN: undefined };
    await start();
    const err = await waitFor<Error>(client({ token: HEALTH_TOKEN }), 'connect_error');
    expect(err.message).toBe('Invalid namespace');
  });

  it('rejects without a token, with a wrong one, and with only a valid site session cookie', async () => {
    await start();
    const u = await createUser(deps.db);
    const { token: sid } = await createSession(deps, u.id, {});
    for (const make of [
      () => client(),
      () => client({ token: 'wrong' }),
      () => client({ token: `${HEALTH_TOKEN}x` }),
      () => client({ headers: { authorization: `Basic ${HEALTH_TOKEN}` } }),
      () => client({ headers: { cookie: `nri_sid=${sid}` } }),
    ]) {
      const c = make();
      const err = await waitFor<Error>(c, 'connect_error');
      expect(err.message).toBe('UNAUTHENTICATED');
      expect(c.connected).toBe(false);
    }
  });

  it('accepts auth.token and sends health.snapshot (same format as GET /api/health/services)', async () => {
    await start();
    const c = client({ token: HEALTH_TOKEN });
    const snap = await waitFor<HealthServicesResponse>(c, HEALTH_SNAPSHOT_EVENT);
    const body = healthServicesResponseSchema.parse(snap);
    const http = await request(createApp(deps))
      .get('/api/health/services')
      .set({ Authorization: `Bearer ${HEALTH_TOKEN}` });
    expect(body.services.map((s) => [s.id, s.status])).toEqual(
      (http.body as HealthServicesResponse).services.map((s) => [s.id, s.status]),
    );
    expect(JSON.stringify(snap)).not.toContain(HEALTH_TOKEN);
  });

  it('accepts Authorization: Bearer on the websocket transport (Postman, bots)', async () => {
    await start();
    const c = client({ headers: { authorization: `Bearer ${HEALTH_TOKEN}` } });
    const snap = await waitFor<HealthServicesResponse>(c, HEALTH_SNAPSHOT_EVENT);
    expect(snap.schemaVersion).toBe(1);
  });

  it('the health token does not open the user namespace', async () => {
    await start();
    const err = await waitFor<Error>(client({ token: HEALTH_TOKEN, ns: '/' }), 'connect_error');
    expect(err.message).toBe('UNAUTHENTICATED');
  });

  it('limits subscribers per instance', async () => {
    await start({ maxClients: 2 });
    const a = client({ token: HEALTH_TOKEN });
    const b = client({ token: HEALTH_TOKEN });
    await Promise.all([waitFor(a, 'connect'), waitFor(b, 'connect')]);
    const err = await waitFor<Error>(client({ token: HEALTH_TOKEN }), 'connect_error');
    expect(err.message).toBe('TOO_MANY_CLIENTS');
  });

  it('after 30 failed handshakes from one address even the right token is refused', async () => {
    await start();
    for (let i = 0; i < HEALTH_AUTH_FAIL_MAX; i++) {
      await waitFor(client({ token: 'wrong' }), 'connect_error');
    }
    const err = await waitFor<Error>(client({ token: HEALTH_TOKEN }), 'connect_error');
    expect(err.message).toBe('RATE_LIMITED');
  });
});

describe('WebSocket /health — Redis outage', () => {
  it('the right token still connects; a wrong one is still rejected', async () => {
    await start();
    const down = () => Promise.reject(new Error('Connection is closed.'));
    for (const cmd of ['get', 'set', 'eval', 'incr', 'hgetall', 'hget', 'ping'] as const) {
      vi.spyOn(base.redis, cmd).mockImplementation(down as never);
    }
    const bad = await waitFor<Error>(client({ token: 'wrong' }), 'connect_error');
    expect(bad.message).toBe('UNAUTHENTICATED');
    const c = client({ token: HEALTH_TOKEN });
    const snap = await waitFor<HealthServicesResponse>(c, HEALTH_SNAPSHOT_EVENT);
    expect(c.connected).toBe(true);
    expect(snap.services.find((s) => s.id === 'redis')!.status).toBe('down');
  });

  it('the fail counter always has a TTL (atomic INCR + EXPIRE), even if a key lost it', async () => {
    await start();
    await waitFor(client({ token: 'wrong' }), 'connect_error');
    const [key] = await base.redis.keys('rl:healthws:*');
    const ttl = await base.redis.ttl(key!);
    expect(ttl).toBeGreaterThan(14 * 60);
    expect(ttl).toBeLessThanOrEqual(15 * 60);
    // Ключ без TTL (напр. після старого коду) — наступна невдача повертає вікно.
    await base.redis.persist(key!);
    await waitFor(client({ token: 'wrong' }), 'connect_error');
    expect(await base.redis.ttl(key!)).toBeGreaterThan(14 * 60);
    expect(await base.redis.get(key!)).toBe('2');
  });
});

describe('WebSocket /health — health.changed', () => {
  it('emitHealth reaches subscribers (and only them)', async () => {
    await start();
    const c = client({ token: HEALTH_TOKEN });
    await waitFor(c, HEALTH_SNAPSHOT_EVENT);
    const ev: HealthChangedEvent = {
      schemaVersion: 1,
      status: 'degraded',
      previousStatus: 'ok',
      checkedAt: new Date().toISOString(),
      changes: [
        { id: 'discord_api', kind: 'external', from: 'ok', to: 'down', message: 'timeout' },
      ],
    };
    const got = waitFor<HealthChangedEvent>(c, HEALTH_CHANGED_EVENT);
    deps.realtime!.emitHealth(ev);
    expect(await got).toEqual(ev);
  });

  it('emitHealth without HEALTH_TOKEN is a no-op', async () => {
    deps.env = { ...deps.env, HEALTH_TOKEN: undefined };
    await start();
    // (Ще й дає адаптеру Redis завершити підписки до закриття хаба.)
    const err = await waitFor<Error>(client({ token: HEALTH_TOKEN }), 'connect_error');
    expect(err.message).toBe('Invalid namespace');
    expect(() =>
      deps.realtime!.emitHealth({
        schemaVersion: 1,
        status: 'ok',
        previousStatus: 'ok',
        checkedAt: new Date().toISOString(),
        changes: [],
      }),
    ).not.toThrow();
  });
});

describe('triggers from app work', () => {
  function fakeMonitor(): HealthMonitor & { trigger: ReturnType<typeof vi.fn> } {
    return {
      trigger: vi.fn(async () => true),
      evaluate: vi.fn(async () => null),
      snapshot: vi.fn(),
      markReady: vi.fn(),
      stop: vi.fn(async () => {}),
    } as unknown as HealthMonitor & { trigger: ReturnType<typeof vi.fn> };
  }

  it('GET /api/health triggers an internal service when its status changes', async () => {
    const m = fakeMonitor();
    deps.healthMonitor = m;
    const app = createApp(deps);
    expect((await request(app).get('/api/health')).status).toBe(200);
    expect(m.trigger).not.toHaveBeenCalled();
    // Цикл задач завис → worker stale → тригер (після кешу 2 с).
    await deps.redis.del('nri:worker:progress');
    vi.setSystemTime(Date.now() + 2_500);
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(503);
    expect(m.trigger).toHaveBeenCalledWith('worker');
    expect(m.trigger).toHaveBeenCalledTimes(1);
  });

  it('a retryable Telegram send failure triggers telegram_bot_api; a permanent one does not', async () => {
    const m = fakeMonitor();
    deps.healthMonitor = m;
    const app = createApp(deps);
    const key = { 'X-Internal-Key': deps.env.INTERNAL_API_KEY };
    // Неіснуючий рядок → 404, тригера немає.
    await request(app).post('/api/internal/telegram/outbox/999999/failed').set(key).send({
      retryable: true,
    });
    expect(m.trigger).not.toHaveBeenCalled();
    const { id } = await insertOutboxRow(deps);
    await request(app)
      .post(`/api/internal/telegram/outbox/${id}/failed`)
      .set(key)
      .send({ retryable: false, error: 'blocked' })
      .expect(204);
    expect(m.trigger).not.toHaveBeenCalled();
    const { id: id2 } = await insertOutboxRow(deps);
    await request(app)
      .post(`/api/internal/telegram/outbox/${id2}/failed`)
      .set(key)
      .send({ retryable: true, error: 'HTTP 502' })
      .expect(204);
    expect(m.trigger).toHaveBeenCalledWith('telegram_bot_api');
  });

  it('POST /api/internal/health/trigger: internal key, known service ids only', async () => {
    const m = fakeMonitor();
    deps.healthMonitor = m;
    const app = createApp(deps);
    const key = { 'X-Internal-Key': deps.env.INTERNAL_API_KEY };
    await request(app).post('/api/internal/health/trigger').send({ service: 'backup' }).expect(401);
    await request(app)
      .post('/api/internal/health/trigger')
      .set(key)
      .send({ service: 'nope' })
      .expect(404);
    await request(app)
      .post('/api/internal/health/trigger')
      .set(key)
      .send({ service: 'Bad Id' })
      .expect(400);
    await request(app)
      .post('/api/internal/health/trigger')
      .set(key)
      .send({ service: 'backup' })
      .expect(202);
    expect(m.trigger).toHaveBeenCalledExactlyOnceWith('backup');
  });
});

describe('handshakeIp', () => {
  it('uses the connection address unless proxies are trusted', () => {
    expect(handshakeIp({ 'x-forwarded-for': '1.1.1.1' }, '10.0.0.2', 0)).toBe('10.0.0.2');
    expect(handshakeIp({ 'x-forwarded-for': '1.1.1.1' }, '10.0.0.2', 1)).toBe('1.1.1.1');
    expect(handshakeIp({ 'x-forwarded-for': '9.9.9.9, 1.1.1.1' }, '10.0.0.2', 1)).toBe('1.1.1.1');
    expect(handshakeIp({}, '10.0.0.2', 1)).toBe('10.0.0.2');
  });
});

/** Рядок черги Telegram (pending) для тестів відмови надсилання. */
async function insertOutboxRow(d: AppDeps): Promise<{ id: number }> {
  const u = await createUser(d.db);
  const [n] = await d.db
    .insert(notifications)
    .values({ userId: u.id, type: 'game.started', category: 'games', payload: { gameId: 1 } })
    .$returningId();
  const [o] = await d.db
    .insert(telegramOutbox)
    .values({
      notificationId: n!.id,
      userId: u.id,
      chatId: '900',
      kind: 'game.started',
      params: { gameId: 1, gameTitle: 'Гра' },
    })
    .$returningId();
  return { id: o!.id };
}
