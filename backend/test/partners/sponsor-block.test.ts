import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { eq } from 'drizzle-orm';
import { createApp } from '../../src/app.js';
import { partnerSponsorStats, partners, partnerships, users } from '../../src/db/schema/index.js';
import { todayKyiv } from '../../src/partners/partners.service.js';
import { sponsorBlock } from '../../src/partners/sponsor-block.service.js';
import { closeDeps, resetDb, testDeps } from '../helpers.js';
import { harness } from '../games/fixtures.js';

const deps = await testDeps();
const { db, redis } = deps;
const app = createApp(deps);
const { userWithAge, call } = harness(deps, app);
const DAY = 86_400_000;
const day = (offset: number) => todayKyiv(new Date(Date.now() + offset * DAY));
const human = { 'User-Agent': 'Mozilla/5.0' };

beforeEach(async () => {
  await redis.flushdb();
  await resetDb(db);
});
afterAll(async () => {
  await redis.flushdb();
  await closeDeps(deps);
});

async function sponsor(name: string, live = true) {
  const [p] = await db
    .insert(partners)
    .values({ name, kind: 'shop', websiteUrl: 'https://shop.example/' })
    .$returningId();
  await db.insert(partnerships).values({
    partnerId: p!.id,
    type: 'sponsor',
    status: live ? 'active' : 'paused',
    startsOn: day(-1),
  });
  return p!.id;
}

describe('sponsor block', () => {
  it('nothing live — empty; one live — shown, views and clicks counted, bots not', async () => {
    expect((await request(app).get('/api/sponsor-block')).body).toEqual({ item: null });
    await sponsor('Пауза', false);
    const id = await sponsor('Крамниця кубиків');
    const res = await request(app).get('/api/sponsor-block').set(human);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['set-cookie']).toBeUndefined();
    expect(res.body.item).toMatchObject({ id, name: 'Крамниця кубиків', hasWebsite: true });
    expect(res.body.item.websiteUrl).toBeUndefined();
    await request(app).get('/api/sponsor-block').set('User-Agent', 'Googlebot');
    const go = await request(app).get(`/api/sponsor-block/${id}/go`).set(human);
    expect(go.status).toBe(302);
    expect(go.headers.location).toBe('https://shop.example/');
    await request(app).get(`/api/sponsor-block/${id}/go`).set('Sec-Purpose', 'prefetch').set(human);
    const [s] = await db.select().from(partnerSponsorStats);
    expect(s).toMatchObject({ partnerId: id, views: 1, clicks: 1 });
    // Живий партнер іншого типу з сайтом — /go не перенаправляє.
    const [other] = await db
      .insert(partners)
      .values({ name: 'Лише картка', kind: 'shop', websiteUrl: 'https://elsewhere.example/' })
      .$returningId();
    await db
      .insert(partnerships)
      .values({ partnerId: other!.id, type: 'listing', status: 'active', startsOn: day(-1) });
    expect((await request(app).get(`/api/sponsor-block/${other!.id}/go`)).status).toBe(404);
    await db.update(partnerships).set({ status: 'ended' }).where(eq(partnerships.partnerId, id));
    expect((await request(app).get(`/api/sponsor-block/${id}/go`)).status).toBe(404);
  });

  it('several sponsors — a different one each day, all in turn', async () => {
    const a = await sponsor('А');
    const b = await sponsor('Б');
    const seen = new Set<number>();
    for (let d = 0; d < 4; d++) {
      const r = await sponsorBlock(deps, false, new Date(Date.now() + d * DAY));
      seen.add(r.item!.id);
    }
    expect([...seen].sort()).toEqual([a, b].sort());
  });

  it('admin: 30-day totals in the partner card and the CSV of all days', async () => {
    const id = await sponsor('Крамниця');
    const u = await userWithAge(30, 'sadmin');
    await db.update(users).set({ role: 'admin' }).where(eq(users.id, u.id));
    await db.insert(partnerSponsorStats).values([
      { partnerId: id, day: day(0), views: 10, clicks: 2 },
      { partnerId: id, day: day(-60), views: 100, clicks: 9 },
    ]);
    const list = await call('get', '/api/admin/partners', u.cookie);
    expect(list.body.items[0].sponsorStats).toEqual({ views: 10, clicks: 2 });
    const csv = await call('get', `/api/admin/partners/${id}/sponsor-stats.csv`, u.cookie);
    expect(csv.status).toBe(200);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.text).toContain('день;покази;переходи');
    expect(csv.text).toContain(`${day(-60)};100;9`);
    const player = await userWithAge(30, 'splayer');
    expect(
      (await call('get', `/api/admin/partners/${id}/sponsor-stats.csv`, player.cookie)).status,
    ).toBe(403);
  });
});
