import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { and, eq } from 'drizzle-orm';
import { createApp } from '../../src/app.js';
import {
  moderationLog,
  notifications,
  partners,
  partnerships,
  users,
} from '../../src/db/schema/index.js';
import { ImageUrlError } from '../../src/http/image-url.js';
import { SITEMAP_KEY } from '../../src/seo/sitemap-cache.js';
import {
  partnersCacheKey,
  runPartnershipsDaily,
  todayKyiv,
} from '../../src/partners/partners.service.js';
import { closeDeps, resetDb, testDeps } from '../helpers.js';
import { harness } from '../games/fixtures.js';

/** Фейкова перевірка логотипа: мережі в тестах немає; `bad-<reason>` у шляху → помилка. */
const checked: string[] = [];
const deps = {
  ...(await testDeps()),
  imageUrlChecker: async (url: string) => {
    checked.push(url);
    const m = /bad-(\w+)/.exec(url);
    if (m) throw new ImageUrlError(m[1] as never);
  },
};
const { db, redis } = deps;
const app = createApp(deps);
const { userWithAge, call } = harness(deps, app);

const LOGO = 'https://img.example/logo.png';
const DAY = 86_400_000;
/** Дата за Києвом зі зсувом у днях від «зараз» тестового годинника. */
const day = (offset: number) => todayKyiv(new Date(Date.now() + offset * DAY));

beforeEach(async () => {
  checked.length = 0;
  await redis.flushdb();
  await resetDb(db);
});
afterAll(async () => {
  await redis.flushdb();
  await closeDeps(deps);
});

async function member(role: 'user' | 'moderator' | 'admin' | 'owner') {
  const u = await userWithAge(30, `${role}${Math.random().toString(36).slice(2, 7)}`);
  if (role !== 'user') await db.update(users).set({ role }).where(eq(users.id, u.id));
  return u;
}

async function partner(patch: Partial<typeof partners.$inferInsert> = {}): Promise<number> {
  const [r] = await db
    .insert(partners)
    .values({ name: 'Клуб', kind: 'club', contact: 'tg @club', note: 'таємно', ...patch })
    .$returningId();
  return r!.id;
}

async function ship(
  partnerId: number,
  patch: Partial<typeof partnerships.$inferInsert> = {},
): Promise<number> {
  const [r] = await db
    .insert(partnerships)
    .values({ partnerId, type: 'listing', status: 'active', startsOn: day(-1), ...patch })
    .$returningId();
  return r!.id;
}

const publicNames = async () =>
  (await request(app).get('/api/partners')).body.items.map((p: { name: string }) => p.name);

describe('public GET /api/partners', () => {
  it('lists only partners with a live listing, without private fields or cookies', async () => {
    const live = await partner({ name: 'Живий', websiteUrl: 'https://live.example' });
    await ship(live);
    await ship(await partner({ name: 'Чернетка' }), { status: 'draft' });
    await ship(await partner({ name: 'Пауза' }), { status: 'paused' });
    await ship(await partner({ name: 'Майбутній' }), { startsOn: day(2) });
    await ship(await partner({ name: 'Минулий' }), { startsOn: day(-10), endsOn: day(-1) });
    await partner({ name: 'Без співпраці' });
    const twice = await partner({ name: 'Двічі' });
    await ship(twice);
    await ship(twice, { endsOn: day(0) });

    const res = await request(app).get('/api/partners');
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('public, max-age=60');
    expect(res.headers['set-cookie']).toBeUndefined();
    expect(res.body.items.map((p: { name: string }) => p.name)).toEqual(['Двічі', 'Живий']);
    expect(res.body.items[1]).toEqual({
      id: live,
      name: 'Живий',
      kind: 'club',
      city: null,
      description: '',
      logoUrl: null,
      websiteUrl: 'https://live.example',
      contacts: '',
      verified: false,
    });
    expect(JSON.stringify(res.body)).not.toMatch(/таємно|tg @club/);
  });

  it('public config says whether the partners link is shown', async () => {
    expect((await request(app).get('/api/public-config')).body.partners).toBe(false);
    await ship(await partner());
    await redis.flushdb();
    expect((await request(app).get('/api/public-config')).body.partners).toBe(true);
  });

  it('sitemap and the preview card exist only with live partners', async () => {
    expect((await request(app).get('/sitemap.xml')).text).not.toContain('/partners');
    expect((await request(app).get('/api/og/partners')).status).toBe(404);
    await ship(await partner());
    await redis.flushdb();
    expect((await request(app).get('/sitemap.xml')).text).toContain('/partners</loc>');
    const og = await request(app).get('/api/og/partners');
    expect(og.status).toBe(200);
    expect(og.text).toContain('Партнери');
  });
});

describe('admin partners', () => {
  it('only admins and the owner may manage partners', async () => {
    for (const role of ['user', 'moderator'] as const) {
      const u = await member(role);
      expect((await call('get', '/api/admin/partners', u.cookie)).status).toBe(403);
      expect(
        (await call('post', '/api/admin/partners', u.cookie, { name: 'X', kind: 'shop' })).status,
      ).toBe(403);
    }
    for (const role of ['admin', 'owner'] as const) {
      const u = await member(role);
      expect((await call('get', '/api/admin/partners', u.cookie)).status).toBe(200);
    }
  });

  it('creates, edits and deletes a partner with journal entries', async () => {
    const admin = await member('admin');
    const created = await call('post', '/api/admin/partners', admin.cookie, {
      name: 'Кубик',
      kind: 'shop',
      city: 'Львів',
      logoUrl: LOGO,
      contact: 'mail',
      note: 'n',
    });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ name: 'Кубик', kind: 'shop', contact: 'mail' });
    expect(created.body.partnerships).toEqual([]);
    expect(checked).toEqual([LOGO]);
    // Новий партнер без співпраці на сайті не видно.
    expect(await publicNames()).toEqual([]);

    const id = created.body.id as number;
    const bad = await call('post', '/api/admin/partners', admin.cookie, {
      name: 'Y',
      kind: 'shop',
      logoUrl: 'https://img.example/bad-not_image.png',
    });
    expect(bad.status).toBe(422);

    const patched = await call('patch', `/api/admin/partners/${id}`, admin.cookie, {
      description: 'Крамниця',
      city: '',
    });
    expect(patched.status).toBe(200);
    expect(patched.body).toMatchObject({ description: 'Крамниця', city: null });

    expect((await call('delete', `/api/admin/partners/${id}`, admin.cookie)).status).toBe(204);
    expect(await db.select().from(partners)).toEqual([]);
    const log = await db.select().from(moderationLog).where(eq(moderationLog.targetId, id));
    expect(log.map((l) => l.action).sort()).toEqual([
      'partners.create',
      'partners.delete',
      'partners.update',
    ]);
    expect(
      (await call('patch', `/api/admin/partners/${id}`, admin.cookie, { name: 'Z' })).status,
    ).toBe(404);
  });

  it('partnerships: create, activate, edit dates, delete; site follows at once', async () => {
    const admin = await member('owner');
    const id = await partner({ name: 'Клуб' });
    await call('get', '/api/partners', admin.cookie); // наповнює кеш
    const created = await call('post', `/api/admin/partners/${id}/partnerships`, admin.cookie, {
      type: 'listing',
      startsOn: day(0),
      endsOn: day(30),
      terms: 'безкоштовно',
    });
    expect(created.status).toBe(201);
    const [s] = created.body.partnerships;
    expect(s).toMatchObject({ status: 'draft', live: false, terms: 'безкоштовно' });
    expect(await publicNames()).toEqual([]);

    const active = await call('patch', `/api/admin/partnerships/${s.id}`, admin.cookie, {
      status: 'active',
    });
    expect(active.status).toBe(200);
    expect(active.body.partnerships[0]).toMatchObject({ status: 'active', live: true });
    expect(await publicNames()).toEqual(['Клуб']);
    expect(await redis.get(SITEMAP_KEY)).toBeNull();

    // Кінець раніше за наявний початок — відмова.
    const wrong = await call('patch', `/api/admin/partnerships/${s.id}`, admin.cookie, {
      endsOn: day(-1),
    });
    expect(wrong.status).toBe(400);

    const paused = await call('patch', `/api/admin/partnerships/${s.id}`, admin.cookie, {
      status: 'paused',
    });
    expect(paused.body.partnerships[0].live).toBe(false);
    expect(await publicNames()).toEqual([]);

    const removed = await call('delete', `/api/admin/partnerships/${s.id}`, admin.cookie);
    expect(removed.status).toBe(200);
    expect(removed.body.partnerships).toEqual([]);
    const actions = (await db.select().from(moderationLog)).map((l) => l.action);
    expect(actions).toEqual([
      'partnerships.create',
      'partnerships.update',
      'partnerships.update',
      'partnerships.delete',
    ]);
    expect(
      (
        await call('post', `/api/admin/partners/999999/partnerships`, admin.cookie, {
          type: 'listing',
          startsOn: day(0),
        })
      ).status,
    ).toBe(404);
  });

  it('admin list shows private fields and live flags', async () => {
    const admin = await member('admin');
    const id = await partner();
    await ship(id);
    await ship(id, { status: 'draft' });
    const res = await call('get', '/api/admin/partners', admin.cookie);
    expect(res.body.items).toHaveLength(1);
    expect(res.body.items[0]).toMatchObject({ contact: 'tg @club', note: 'таємно' });
    expect(res.body.items[0].partnerships.map((s: { live: boolean }) => s.live)).toEqual([
      true,
      false,
    ]);
  });
});

describe('daily partnerships step', () => {
  it('warns admins and the owner once, 7 days before the end', async () => {
    const owner = await member('owner');
    const admin = await member('admin');
    const mod = await member('moderator');
    const id = await partner({ name: 'Кубик' });
    const soon = await ship(id, { endsOn: day(7) });
    await ship(id, { endsOn: day(8) }); // ще рано
    await ship(id, { endsOn: day(3), status: 'paused' }); // не показується — не нагадуємо

    expect(await runPartnershipsDaily(deps)).toBe(1);
    const rows = await db
      .select()
      .from(notifications)
      .where(eq(notifications.type, 'partnership.ending'));
    expect(rows.map((r) => r.userId).sort()).toEqual([owner.id, admin.id].sort());
    expect(rows.map((r) => r.userId)).not.toContain(mod.id);
    expect(rows[0]!.payload).toMatchObject({ partnerName: 'Кубик', endsOn: day(7) });

    // Повторний прохід — без нових сповіщень.
    expect(await runPartnershipsDaily(deps)).toBe(0);
    // Новий кінець — нагадування знову можливе.
    const admin2 = await member('admin');
    await call('patch', `/api/admin/partnerships/${soon}`, admin2.cookie, { endsOn: day(5) });
    expect(await runPartnershipsDaily(deps)).toBe(1);
  });

  it('ends finished partnerships and drops them from the site', async () => {
    const id = await partner({ name: 'Старий' });
    const old = await ship(id, { startsOn: day(-30), endsOn: day(-1) });
    await ship(id, { startsOn: day(-30), endsOn: day(-1), status: 'paused' });
    await redis.set(partnersCacheKey(day(0)), JSON.stringify({ items: [{ name: 'x' }] }));

    expect(await runPartnershipsDaily(deps)).toBe(1);
    const [row] = await db.select().from(partnerships).where(eq(partnerships.id, old));
    expect(row!.status).toBe('ended');
    expect(await redis.get(partnersCacheKey(day(0)))).toBeNull();
    const [log] = await db
      .select()
      .from(moderationLog)
      .where(and(eq(moderationLog.action, 'partnerships.expire')));
    expect(log).toMatchObject({ actorId: null, targetId: id });
  });
});
