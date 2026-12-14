import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { LEGAL_DOCS, type TrafficDto } from '@nri/shared';
import { createApp } from '../../src/app.js';
import { trafficStats } from '../../src/db/schema/index.js';
import { trafficReport } from '../../src/marketing/traffic.js';
import { closeDeps, createUser, resetDb, testDeps } from '../helpers.js';
import { futureMondayKyiv, harness } from '../games/fixtures.js';

const deps = await testDeps();
const { db, redis } = deps;
const app = createApp(deps);
const h = harness(deps, app);

afterAll(() => closeDeps(deps));
beforeEach(async () => {
  await redis.flushdb();
  await resetDb(db);
});

const visit = (source: string, cookie?: string, agent = 'Mozilla/5.0') =>
  h.call('post', '/api/visits', cookie, { source }).set('User-Agent', agent);
const rows = () => db.select().from(trafficStats);
const staff = async (role: 'admin' | 'moderator' | 'owner') =>
  h.login((await createUser(db, { role, nickname: `staff_${role}` })).id);

describe('POST /api/visits', () => {
  it('counts visits per source without anything about the person', async () => {
    expect((await visit('ig')).status).toBe(204);
    expect((await visit('ig')).status).toBe(204);
    expect((await visit('tiktok')).status).toBe(204);
    const r = await rows();
    expect(r.map((x) => [x.source, x.metric, x.n]).sort()).toEqual([
      ['ig', 'visit', 2],
      ['tiktok', 'visit', 1],
    ]);
    expect(Object.keys(r[0]!).sort()).toEqual(['day', 'metric', 'n', 'source']);
  });

  it('robots and staff are not counted; unknown source — 400', async () => {
    expect((await visit('yt', undefined, 'Googlebot/2.1')).status).toBe(204);
    expect((await visit('yt', await staff('owner'))).status).toBe(204);
    expect((await visit('nope')).status).toBe(400);
    expect((await visit('none')).status).toBe(400);
    expect(await rows()).toEqual([]);
  });
});

describe('actions', () => {
  it('a published game counts for the header source; a draft does not; no header — none', async () => {
    const gm = await h.userWithAge(30, 'gm_source');
    const a = await h.createGame(gm.cookie, {});
    expect(await rows()).toEqual([]);
    const publish = (id: number) => h.call('post', `/api/games/${id}/publish`, gm.cookie);
    expect((await publish(a).set('X-Nri-Source', 'threads')).status).toBe(200);
    // Повторна публікація — помилка, лічильник не росте.
    expect((await publish(a).set('X-Nri-Source', 'threads')).status).toBeGreaterThanOrEqual(400);
    const b = await h.createGame(gm.cookie, {});
    expect((await publish(b)).status).toBe(200);
    expect((await rows()).map((x) => [x.source, x.metric, x.n]).sort()).toEqual([
      ['none', 'game', 1],
      ['threads', 'game', 1],
    ]);
  });

  it('signup and application count after success only', async () => {
    const u = await createUser(db, { status: 'pending', nickname: null, birthDate: null });
    const cookie = await h.login(u.id);
    const send = (body: object) =>
      h.call('post', '/api/me/complete-profile', cookie, body).set('X-Nri-Source', 'yt');
    expect((await send({})).status).toBe(400);
    expect(await rows()).toEqual([]);
    const ok = await send({
      nickname: 'new_player',
      birthDate: '1995-05-05',
      timezone: 'Europe/Kyiv',
      acceptedLegal: { terms: LEGAL_DOCS.terms, privacy: LEGAL_DOCS.privacy },
    });
    expect(ok.status).toBe(200);
    const gm = await h.userWithAge(30, 'gm_apply');
    const id = await h.createGame(gm.cookie, { startsAt: futureMondayKyiv() }, true);
    const applied = await h
      .call('post', `/api/games/${id}/applications`, cookie, {
        warningsAccepted: true,
        answers: [],
      })
      .set('X-Nri-Source', 'yt');
    expect(applied.status).toBe(201);
    expect((await rows()).filter((r) => r.source === 'yt').map((r) => [r.metric, r.n])).toEqual([
      ['signup', 1],
      ['application', 1],
    ]);
  });
});

describe('GET /api/admin/traffic', () => {
  it('admin and owner only; unknown period — 400', async () => {
    expect((await h.call('get', '/api/admin/traffic')).status).toBe(401);
    expect((await h.call('get', '/api/admin/traffic', await staff('moderator'))).status).toBe(403);
    const owner = await staff('owner');
    expect((await h.call('get', '/api/admin/traffic?days=5', owner)).status).toBe(400);
    const res = await h.call('get', '/api/admin/traffic?days=30', owner);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ sources: [], days: [] });
  });

  it('sums by source and by day inside the period (Kyiv days)', async () => {
    await db.insert(trafficStats).values([
      { day: '2026-12-07', source: 'ig', metric: 'visit', n: 99 },
      { day: '2026-12-08', source: 'ig', metric: 'visit', n: 2 },
      { day: '2026-12-14', source: 'ig', metric: 'visit', n: 3 },
      { day: '2026-12-14', source: 'ig', metric: 'signup', n: 1 },
      { day: '2026-12-14', source: 'none', metric: 'poll', n: 7 },
      { day: '2026-12-14', source: 'tg', metric: 'visit', n: 9 },
    ]);
    // 23:30 UTC 13 грудня — за Києвом уже 14-те.
    const d: TrafficDto = await trafficReport(deps, 7, new Date('2026-12-13T23:30:00Z'));
    expect([d.from, d.to]).toEqual(['2026-12-08', '2026-12-14']);
    expect(d.sources.map((s) => [s.source, s.visit, s.signup, s.poll])).toEqual([
      ['tg', 9, 0, 0],
      ['ig', 5, 1, 0],
      ['none', 0, 0, 7],
    ]);
    expect(d.days.map((x) => [x.day, x.visit])).toEqual([
      ['2026-12-14', 12],
      ['2026-12-08', 2],
    ]);
    expect(d.days[0]!.sources.map((s) => s.source)).toEqual(['tg', 'ig', 'none']);
  });
});
