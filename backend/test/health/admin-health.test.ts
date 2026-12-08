import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { io as connect, type Socket } from 'socket.io-client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import {
  ADMIN_HEALTH_UNWATCH_EVENT,
  ADMIN_HEALTH_WATCH_EVENT,
  HEALTH_CHANGED_EVENT,
  HEALTH_SCHEMA_VERSION,
  type HealthChangedEvent,
} from '@nri/shared';
import type { AppDeps } from '../../src/app.js';
import { createApp } from '../../src/app.js';
import { createSession } from '../../src/auth/session.service.js';
import { createHttpServer } from '../../src/http-server.js';
import type { RealtimeHub } from '../../src/realtime/socket.js';
import { closeDeps, createUser, resetDb, testDeps } from '../helpers.js';

let deps: AppDeps;
let server: Server;
let hub: RealtimeHub;
let url: string;
const clients: Socket[] = [];

beforeEach(async () => {
  deps = await testDeps();
  await deps.redis.flushdb();
  await resetDb(deps.db);
  server = createHttpServer(deps);
  hub = deps.realtime!;
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  for (const c of clients.splice(0)) c.close();
  await hub.close();
  await new Promise<void>((r) => server.close(() => r()));
  await deps.redis.flushdb();
  await closeDeps(deps);
});

async function cookieOf(role: 'user' | 'moderator' | 'admin' | 'owner', name: string) {
  const u = await createUser(deps.db, { nickname: name, role });
  const { token } = await createSession(deps, u.id, {});
  return { id: u.id, token, cookie: `nri_sid=${token}; nri_csrf=t` };
}

async function socketOf(token: string): Promise<{ s: Socket; got: HealthChangedEvent[] }> {
  const s = connect(url, {
    transports: ['websocket'],
    reconnection: false,
    extraHeaders: { cookie: `nri_sid=${token}` },
  });
  clients.push(s);
  const got: HealthChangedEvent[] = [];
  s.on(HEALTH_CHANGED_EVENT, (e: HealthChangedEvent) => got.push(e));
  await new Promise<void>((r) => s.once('connect', () => r()));
  return { s, got };
}

const EVENT: HealthChangedEvent = {
  schemaVersion: HEALTH_SCHEMA_VERSION,
  status: 'degraded',
  previousStatus: 'ok',
  checkedAt: new Date().toISOString(),
  changes: [],
} as unknown as HealthChangedEvent;

const until = async (cond: () => boolean) => {
  for (let i = 0; i < 50 && !cond(); i++) await new Promise((r) => setTimeout(r, 20));
};

describe('«Стан сервісів» в адмінці (План 75)', () => {
  it('GET /api/admin/health: admin and owner only; ours and theirs in one snapshot', async () => {
    const app = createApp(deps);
    const get = (cookie?: string) => {
      const r = request(app).get('/api/admin/health');
      return cookie ? r.set('Cookie', cookie) : r;
    };
    expect((await get()).status).toBe(401);
    expect((await get((await cookieOf('moderator', 'Mod')).cookie)).status).toBe(403);
    const res = await get((await cookieOf('admin', 'Admin')).cookie);
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body.schemaVersion).toBe(HEALTH_SCHEMA_VERSION);
    const kinds = new Set(res.body.services.map((s: { kind: string }) => s.kind));
    expect(kinds).toEqual(new Set(['internal', 'external']));
    expect(res.body.services.find((s: { id: string }) => s.id === 'mysql').status).toBe('ok');
    const owner = await cookieOf('owner', 'Owner');
    const check = await request(app)
      .post('/api/admin/health/check')
      .set('Cookie', owner.cookie)
      .set('X-CSRF-Token', 't')
      .send({});
    expect(check.status).toBe(200);
    expect(check.body.services.length).toBe(res.body.services.length);
  });

  it('socket: only staff (admin) join the room and get health.changed; unwatch stops it', async () => {
    const admin = await cookieOf('admin', 'Admin');
    const user = await cookieOf('user', 'User');
    const a = await socketOf(admin.token);
    const u = await socketOf(user.token);
    expect(await a.s.timeout(5000).emitWithAck(ADMIN_HEALTH_WATCH_EVENT, {})).toEqual({ ok: true });
    expect(await u.s.timeout(5000).emitWithAck(ADMIN_HEALTH_WATCH_EVENT, {})).toEqual({
      ok: false,
    });
    hub.emitHealth(EVENT);
    await until(() => a.got.length > 0);
    expect(a.got).toHaveLength(1);
    expect(u.got).toHaveLength(0);
    a.s.emit(ADMIN_HEALTH_UNWATCH_EVENT, {});
    await new Promise((r) => setTimeout(r, 100));
    hub.emitHealth(EVENT);
    await new Promise((r) => setTimeout(r, 200));
    expect(a.got).toHaveLength(1);
  });
});
