import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/app.js';
import { captureLogs } from '../../src/lib/logger.js';
import { closeDeps, resetDb, testDeps } from '../helpers.js';
import { harness } from '../games/fixtures.js';

const deps = await testDeps();
const { db, redis } = deps;
const app = createApp(deps);
const { userWithAge, createGame } = harness(deps, app);

let cap: ReturnType<typeof captureLogs>;
beforeEach(async () => {
  await redis.flushdb();
  await resetDb(db);
  cap = captureLogs();
});
afterEach(() => cap.restore());
afterAll(async () => {
  await redis.flushdb();
  await closeDeps(deps);
});

const httpLines = () => cap.lines.filter((l) => l.msg === 'http request');

describe('HTTP request log', () => {
  it('logs method, route template (not the raw URL), status, duration, reqId and userId', async () => {
    const gm = await userWithAge(30);
    const id = await createGame(gm.cookie);
    cap.lines.length = 0;
    const res = await request(app).get(`/api/games/${id}?secret=q1`).set('Cookie', gm.cookie);
    expect(res.status).toBe(200);
    const [line] = httpLines();
    expect(line).toMatchObject({
      method: 'GET',
      route: '/api/games/:id',
      status: 200,
      durationMs: expect.any(Number),
      reqId: res.headers['x-request-id'],
      userId: gm.id,
      service: 'backend',
    });
    expect(cap.raw.join('')).not.toContain('secret=q1');
    // Тіла й заголовки запиту в лог не пишуться.
    expect(cap.raw.join('')).not.toContain('nri_sid');
  });

  it('keeps the template of nested routers even when the handler fails', async () => {
    const gm = await userWithAge(30);
    cap.lines.length = 0;
    await request(app).get('/api/games/999999/notes').set('Cookie', gm.cookie);
    const [line] = httpLines();
    expect(line!.route).toBe('/api/games/:id/notes');
    expect(line!.status).toBeGreaterThanOrEqual(400);
  });

  it('echoes a valid incoming X-Request-Id and replaces an invalid one', async () => {
    const ok = await request(app).get('/api/health/live').set('X-Request-Id', 'proxy-req-12345');
    expect(ok.headers['x-request-id']).toBe('proxy-req-12345');
    const bad = await request(app)
      .get('/api/health/live')
      .set('X-Request-Id', 'bad id with spaces <script>');
    expect(bad.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
    const none = await request(app).get('/api/health/live');
    expect(none.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
    expect(httpLines().map((l) => l.reqId)).toEqual([
      'proxy-req-12345',
      bad.headers['x-request-id'],
      none.headers['x-request-id'],
    ]);
    // Опитування health — на рівні debug.
    expect(httpLines().every((l) => l.level === 'debug')).toBe(true);
  });

  it('unmatched paths: numeric ids and token-like segments are masked, query dropped', async () => {
    await request(app).get('/api/nope/12345/AbCdEf0123456789XyZ?email=a@b.cc');
    expect(httpLines()[0]).toMatchObject({ route: '/api/nope/:id/:token', status: 404 });
  });

  it('unmatched paths: any segment longer than 24 characters is masked, even without digits', async () => {
    await request(app).get('/api/nope/abcdefghijklmnopqrstuvwxyzABCD/short');
    expect(httpLines()[0]).toMatchObject({ route: '/api/nope/:token/short', status: 404 });
  });

  it('never logs the ICS feed token from /api/cal/… paths', async () => {
    const token = 'Zx9-feedtoken-abcdefghijklmnopqrstuv';
    await request(app).get(`/api/cal/${token}.ics`);
    expect(httpLines()).toHaveLength(1);
    expect(cap.raw.join('')).not.toContain('feedtoken');
  });

  it('never logs cookies, CSRF tokens or the internal key sent with a request', async () => {
    await request(app)
      .post('/api/internal/telegram/link')
      .set('Cookie', 'nri_sid=cookie-secret-1; nri_csrf=csrf-secret-2')
      .set('X-CSRF-Token', 'csrf-secret-2')
      .set('X-Internal-Key', deps.env.INTERNAL_API_KEY)
      .set('Authorization', 'Bearer auth-secret-3')
      .send({ token: 'link-secret-4' });
    expect(httpLines()).toHaveLength(1);
    const all = cap.raw.join('');
    for (const s of ['cookie-secret-1', 'csrf-secret-2', 'auth-secret-3', 'link-secret-4']) {
      expect(all).not.toContain(s);
    }
    expect(all).not.toContain(deps.env.INTERNAL_API_KEY);
  });
});
