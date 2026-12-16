import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { eq } from 'drizzle-orm';
import { createApp } from '../../src/app.js';
import { partnerWidgetViews, partners, partnerships, users } from '../../src/db/schema/index.js';
import { todayKyiv } from '../../src/partners/partners.service.js';
import { closeDeps, resetDb, testDeps } from '../helpers.js';
import { harness } from '../games/fixtures.js';

const deps = await testDeps();
const { db, redis } = deps;
const app = createApp(deps);
const { userWithAge, call } = harness(deps, app);
const DAY = 86_400_000;
const day = (offset: number) => todayKyiv(new Date(Date.now() + offset * DAY));

beforeEach(async () => {
  await redis.flushdb();
  await resetDb(db);
});
afterAll(async () => {
  await redis.flushdb();
  await closeDeps(deps);
});

async function person(nick: string, role: 'user' | 'admin' = 'user') {
  const u = await userWithAge(30, nick);
  if (role !== 'user') await db.update(users).set({ role }).where(eq(users.id, u.id));
  return u;
}

async function partner(ownerId: number, types: string[]) {
  const [p] = await db
    .insert(partners)
    .values({ name: 'Гільдія', kind: 'club', city: 'Київ', ownerUserId: ownerId })
    .$returningId();
  for (const type of types)
    await db
      .insert(partnerships)
      .values({ partnerId: p!.id, type, status: 'active', startsOn: day(-1) });
  return p!.id;
}

describe('widget', () => {
  it('the owner sets the look and gets a key; others 404; not live — refused', async () => {
    const owner = await person('wowner');
    const other = await person('wother');
    const id = await partner(owner.id, ['widget']);
    const empty = await call('get', `/api/clubs/${id}/widget`, owner.cookie);
    expect(empty.body).toMatchObject({ live: true, widget: null, views: { last7: 0, last30: 0 } });
    const saved = await call('put', `/api/clubs/${id}/widget`, owner.cookie, {
      theme: 'night-city',
      accent: '#AA3300',
    });
    expect(saved.body.widget).toMatchObject({ theme: 'night-city', accent: '#aa3300' });
    expect(saved.body.widget.key).toMatch(/^[0-9a-f]{32}$/);
    const again = await call('put', `/api/clubs/${id}/widget`, owner.cookie, {
      theme: 'quest-board',
      accent: '#112233',
    });
    expect(again.body.widget.key).toBe(saved.body.widget.key);
    expect((await call('get', `/api/clubs/${id}/widget`, other.cookie)).status).toBe(404);
    expect(
      (await call('put', `/api/clubs/${id}/widget`, owner.cookie, { theme: 'x', accent: 'red' }))
        .status,
    ).toBe(400);

    const dead = await partner(owner.id, []);
    const r = await call('put', `/api/clubs/${dead}/widget`, owner.cookie, {
      theme: 'quest-board',
      accent: '#112233',
    });
    expect(r.status).toBe(400);
  });

  it('public data: CORS for any site, no cookie, the partner events only; views counted', async () => {
    const owner = await person('wowner2');
    const id = await partner(owner.id, ['widget', 'poster']);
    const otherId = await partner(owner.id, ['poster']);
    const { body } = await call('put', `/api/clubs/${id}/widget`, owner.cookie, {
      theme: 'quest-board',
      accent: '#112233',
    });
    const key = body.widget.key as string;
    await call('post', `/api/clubs/${id}/poster`, owner.cookie, {
      title: 'Турнір',
      date: day(2),
      startTime: '18:00',
    });
    await call('post', `/api/clubs/${otherId}/poster`, owner.cookie, {
      title: 'Чужа подія',
      date: day(2),
      startTime: '18:00',
    });
    const res = await request(app)
      .get(`/api/widget/${key}`)
      .set('Origin', 'https://partner.example')
      .set('User-Agent', 'Mozilla/5.0');
    expect(res.status).toBe(200);
    expect(res.headers['access-control-allow-origin']).toBe('*');
    expect(res.headers['set-cookie']).toBeUndefined();
    expect(res.headers['cache-control']).toBe('public, max-age=300');
    expect(res.body.items.map((i: { title: string }) => i.title)).toEqual(['Турнір']);
    expect(res.body).toMatchObject({ partner: { name: 'Гільдія' }, accent: '#112233' });
    await request(app).get(`/api/widget/${key}`).set('User-Agent', 'Googlebot/2.1');
    const [v] = await db.select().from(partnerWidgetViews);
    expect(v).toMatchObject({ partnerId: id, views: 1 });
    expect((await call('get', `/api/clubs/${id}/widget`, owner.cookie)).body.views).toEqual({
      last7: 1,
      last30: 1,
    });

    // Новий ключ — старий перестає діяти; пауза співпраці — віджет зникає.
    const rotated = await call('post', `/api/clubs/${id}/widget/key`, owner.cookie);
    expect(rotated.body.widget.key).not.toBe(key);
    expect((await request(app).get(`/api/widget/${key}`)).status).toBe(404);
    await db.update(partnerships).set({ status: 'paused' }).where(eq(partnerships.type, 'widget'));
    expect((await request(app).get(`/api/widget/${rotated.body.widget.key}`)).status).toBe(404);
    expect((await request(app).get('/api/widget/not-a-key')).status).toBe(404);
  });

  it('preview and HEAD are not counted; preflight, CORP and 404 headers', async () => {
    const owner = await person('wowner4');
    const id = await partner(owner.id, ['widget']);
    const { body } = await call('put', `/api/clubs/${id}/widget`, owner.cookie, {
      theme: 'quest-board',
      accent: '#112233',
    });
    const key = body.widget.key as string;
    const pre = await request(app)
      .get(`/api/widget/${key}?preview=123`)
      .set('User-Agent', 'Mozilla/5.0');
    expect(pre.status).toBe(200);
    expect(pre.headers['cross-origin-resource-policy']).toBe('cross-origin');
    await request(app).head(`/api/widget/${key}`).set('User-Agent', 'Mozilla/5.0');
    expect(await db.select().from(partnerWidgetViews)).toEqual([]);
    const opt = await request(app)
      .options(`/api/widget/${key}`)
      .set('Origin', 'https://partner.example')
      .set('Access-Control-Request-Method', 'GET');
    expect(opt.status).toBe(204);
    expect(opt.headers['access-control-allow-origin']).toBe('*');
    const missing = await request(app).get(`/api/widget/${'0'.repeat(32)}`);
    expect(missing.status).toBe(404);
    expect(missing.headers['cache-control']).toBe('no-store');
  });

  it('admin sees widget views of the last 30 days', async () => {
    const owner = await person('wowner3');
    const admin = await person('wadmin', 'admin');
    const id = await partner(owner.id, ['widget']);
    const none = await call('get', '/api/admin/partners', admin.cookie);
    expect(none.body.items[0].widgetViews).toBeNull();
    await call('put', `/api/clubs/${id}/widget`, owner.cookie, {
      theme: 'quest-board',
      accent: '#112233',
    });
    await db.insert(partnerWidgetViews).values([
      { partnerId: id, day: day(0), views: 3 },
      { partnerId: id, day: day(-40), views: 100 },
    ]);
    const list = await call('get', '/api/admin/partners', admin.cookie);
    expect(list.body.items[0].widgetViews).toBe(3);
  });
});
