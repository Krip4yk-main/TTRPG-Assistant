import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { asc, eq } from 'drizzle-orm';
import { createApp } from '../../src/app.js';
import { moderationLog, sponsors, users } from '../../src/db/schema/index.js';
import { ImageUrlError } from '../../src/http/image-url.js';
import { SPONSORS_CACHE_KEY } from '../../src/sponsors/sponsors.service.js';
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

const BASE = '/api/admin/sponsors';
const LOGO = 'https://img.example/logo.png';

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

const body = (patch: Record<string, unknown> = {}) => ({
  name: 'Кубики',
  description: 'Магазин настільних ігор',
  logoUrl: LOGO,
  ...patch,
});

async function insert(patch: Partial<typeof sponsors.$inferInsert> = {}): Promise<number> {
  const [r] = await db
    .insert(sponsors)
    .values({ name: 'S', description: 'D', logoUrl: LOGO, ...patch })
    .$returningId();
  return r!.id;
}

const order = async () =>
  (await db.select().from(sponsors).orderBy(asc(sponsors.sort), asc(sponsors.id))).map(
    (s) => s.name,
  );

describe('public GET /api/sponsors', () => {
  it('lists only published sponsors in order, without session, cookies or drafts', async () => {
    await insert({ name: 'B', sort: 2, status: 'published', websiteUrl: 'https://b.example' });
    await insert({ name: 'Draft', sort: 0, status: 'draft' });
    await insert({ name: 'A', sort: 1, status: 'published' });
    const res = await request(app).get('/api/sponsors');
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('public, max-age=60');
    expect(res.headers['set-cookie']).toBeUndefined();
    expect(res.body.items.map((s: { name: string }) => s.name)).toEqual(['A', 'B']);
    expect(res.body.items[1]).toEqual({
      id: expect.any(Number),
      name: 'B',
      description: 'D',
      logoUrl: LOGO,
      websiteUrl: 'https://b.example',
    });
    expect(JSON.stringify(res.body)).not.toContain('Draft');
  });

  it('is cached and the cache is reset by admin changes', async () => {
    const admin = await member('admin');
    expect((await request(app).get('/api/sponsors')).body.items).toEqual([]);
    expect(await redis.get(SPONSORS_CACHE_KEY)).not.toBeNull();
    const created = await call('post', BASE, admin.cookie, body({ status: 'published' }));
    expect(created.status).toBe(201);
    expect(await redis.get(SPONSORS_CACHE_KEY)).toBeNull();
    expect((await request(app).get('/api/sponsors')).body.items).toHaveLength(1);
    expect((await call('post', `${BASE}/${created.body.id}/unpublish`, admin.cookie)).status).toBe(
      200,
    );
    expect((await request(app).get('/api/sponsors')).body.items).toEqual([]);
  });
});

describe('admin sponsors: permissions', () => {
  it('guest 401, user and moderator 403 on every action; admin and owner allowed', async () => {
    const id = await insert();
    const actions = [
      ['get', BASE, undefined],
      ['post', BASE, body()],
      ['patch', `${BASE}/${id}`, { name: 'X' }],
      ['post', `${BASE}/${id}/move`, { direction: 'up' }],
      ['post', `${BASE}/${id}/publish`, undefined],
      ['post', `${BASE}/${id}/unpublish`, undefined],
      ['delete', `${BASE}/${id}`, undefined],
    ] as const;
    for (const [method, path, payload] of actions) {
      expect((await call(method, path, undefined, payload)).status, `${method} ${path}`).toBe(401);
      for (const role of ['user', 'moderator'] as const) {
        const res = await call(method, path, (await member(role)).cookie, payload);
        expect(res.status, `${role} ${method} ${path}`).toBe(403);
        expect(res.body.error.code).toBe('MODERATION_FORBIDDEN');
      }
    }
    expect(await order()).toEqual(['S']);
    expect(await db.select().from(moderationLog)).toEqual([]);
    expect((await call('get', BASE, (await member('admin')).cookie)).status).toBe(200);
    expect((await call('get', BASE, (await member('owner')).cookie)).status).toBe(200);
    const owner = await member('owner');
    expect((await call('post', BASE, owner.cookie, body())).status).toBe(201);
  });

  it('requires CSRF for writes', async () => {
    const admin = await member('admin');
    const res = await request(app)
      .post(BASE)
      .set('Cookie', admin.cookie.replace(/nri_csrf=[^;]+/, 'nri_csrf=other'))
      .set('X-CSRF-Token', 't')
      .send(body());
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('CSRF');
  });

  it('role demoted in DB is re-checked (session cache is not trusted for writes)', async () => {
    const admin = await member('admin');
    await call('get', BASE, admin.cookie);
    await db.update(users).set({ role: 'moderator' }).where(eq(users.id, admin.id));
    expect((await call('post', BASE, admin.cookie, body())).status).toBe(403);
  });
});

describe('admin sponsors: CRUD and log', () => {
  it('lists all incl. drafts with sort, status and timestamps', async () => {
    const admin = await member('admin');
    await insert({ name: 'Draft', sort: 1 });
    await insert({ name: 'Pub', sort: 0, status: 'published' });
    const res = await call('get', BASE, admin.cookie);
    expect(res.status).toBe(200);
    expect(res.body.items.map((s: { name: string }) => s.name)).toEqual(['Pub', 'Draft']);
    expect(res.body.items[1]).toMatchObject({
      status: 'draft',
      sort: 1,
      websiteUrl: null,
      createdAt: expect.any(String),
      updatedAt: expect.any(String),
    });
  });

  it('creates a draft at the end of the list, checks the logo, writes the log', async () => {
    const admin = await member('admin');
    await insert({ name: 'First', sort: 4 });
    const res = await call(
      'post',
      BASE,
      admin.cookie,
      body({ name: '  Кубики  ', websiteUrl: 'https://kubyky.example/shop' }),
    );
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      name: 'Кубики',
      status: 'draft',
      sort: 5,
      logoUrl: LOGO,
      websiteUrl: 'https://kubyky.example/shop',
    });
    expect(checked).toEqual([LOGO]);
    const [log] = await db.select().from(moderationLog);
    expect(log).toMatchObject({
      actorId: admin.id,
      action: 'sponsors.create',
      targetType: 'sponsor',
      targetId: res.body.id,
      meta: { name: 'Кубики', after: expect.objectContaining({ status: 'draft', sort: 5 }) },
    });
  });

  it('updates fields; logo re-checked only when changed; log keeps before/after', async () => {
    const admin = await member('admin');
    const id = await insert({ name: 'Old', websiteUrl: 'https://old.example' });
    const res = await call('patch', `${BASE}/${id}`, admin.cookie, {
      name: 'New',
      logoUrl: LOGO,
      websiteUrl: '',
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ name: 'New', websiteUrl: null });
    expect(checked).toEqual([]);
    const next = 'https://img.example/next.png';
    expect((await call('patch', `${BASE}/${id}`, admin.cookie, { logoUrl: next })).status).toBe(
      200,
    );
    expect(checked).toEqual([next]);
    const logs = await db.select().from(moderationLog).orderBy(asc(moderationLog.id));
    expect(logs.map((l) => l.action)).toEqual(['sponsors.update', 'sponsors.update']);
    expect(logs[0]!.meta).toMatchObject({
      before: { name: 'Old', websiteUrl: 'https://old.example' },
      after: { name: 'New', websiteUrl: null },
    });
  });

  it('publishes and unpublishes (idempotent without extra log rows)', async () => {
    const admin = await member('admin');
    const id = await insert();
    const pub = await call('post', `${BASE}/${id}/publish`, admin.cookie);
    expect(pub.status).toBe(200);
    expect(pub.body.status).toBe('published');
    expect((await call('post', `${BASE}/${id}/publish`, admin.cookie)).status).toBe(200);
    const unpub = await call('post', `${BASE}/${id}/unpublish`, admin.cookie);
    expect(unpub.body.status).toBe('draft');
    const logs = await db.select().from(moderationLog).orderBy(asc(moderationLog.id));
    expect(logs.map((l) => l.action)).toEqual(['sponsors.publish', 'sponsors.unpublish']);
    expect(logs.map((l) => l.meta)).toEqual([
      expect.objectContaining({ from: 'draft', to: 'published' }),
      expect.objectContaining({ from: 'published', to: 'draft' }),
    ]);
  });

  it('deletes with a log snapshot; unknown id → 404', async () => {
    const admin = await member('admin');
    const id = await insert({ name: 'Gone' });
    expect((await call('delete', `${BASE}/${id}`, admin.cookie)).status).toBe(204);
    expect(await order()).toEqual([]);
    const [log] = await db.select().from(moderationLog);
    expect(log).toMatchObject({
      action: 'sponsors.delete',
      targetId: id,
      meta: { name: 'Gone', before: expect.objectContaining({ logoUrl: LOGO }) },
    });
    for (const [method, path, payload] of [
      ['delete', `${BASE}/${id}`, undefined],
      ['patch', `${BASE}/${id}`, { name: 'X' }],
      ['post', `${BASE}/${id}/publish`, undefined],
      ['post', `${BASE}/${id}/move`, { direction: 'up' }],
    ] as const) {
      const res = await call(method, path, admin.cookie, payload);
      expect(res.status, `${method} ${path}`).toBe(404);
    }
  });
});

describe('admin sponsors: ordering', () => {
  it('moves up/down by one position (edges are no-ops) and renumbers', async () => {
    const admin = await member('admin');
    const a = await insert({ name: 'A', sort: 0 });
    await insert({ name: 'B', sort: 0 });
    const c = await insert({ name: 'C', sort: 7 });
    const up = await call('post', `${BASE}/${c}/move`, admin.cookie, { direction: 'up' });
    expect(up.status).toBe(200);
    expect(up.body.items.map((s: { name: string }) => s.name)).toEqual(['A', 'C', 'B']);
    expect(up.body.items.map((s: { sort: number }) => s.sort)).toEqual([0, 1, 2]);
    expect(await order()).toEqual(['A', 'C', 'B']);
    expect(
      (await call('post', `${BASE}/${a}/move`, admin.cookie, { direction: 'up' })).body.items.map(
        (s: { name: string }) => s.name,
      ),
    ).toEqual(['A', 'C', 'B']);
    await call('post', `${BASE}/${a}/move`, admin.cookie, { direction: 'down' });
    expect(await order()).toEqual(['C', 'A', 'B']);
    const logs = await db.select().from(moderationLog).orderBy(asc(moderationLog.id));
    expect(logs.map((l) => [l.action, l.targetId, l.meta])).toEqual([
      ['sponsors.move', c, { name: 'C', direction: 'up', from: 2, to: 1 }],
      ['sponsors.move', a, { name: 'A', direction: 'down', from: 0, to: 1 }],
    ]);
  });

  it('sets the order explicitly via PATCH sort', async () => {
    const admin = await member('admin');
    await insert({ name: 'A', sort: 1 });
    const b = await insert({ name: 'B', sort: 2 });
    expect((await call('patch', `${BASE}/${b}`, admin.cookie, { sort: 0 })).status).toBe(200);
    expect(await order()).toEqual(['B', 'A']);
  });
});

describe('admin sponsors: validation', () => {
  it('rejects bad lengths, non-https and unknown fields with 400', async () => {
    const admin = await member('admin');
    const bad = [
      body({ name: '' }),
      body({ name: 'x'.repeat(81) }),
      body({ description: 'x'.repeat(301) }),
      body({ logoUrl: 'http://img.example/logo.png' }),
      body({ logoUrl: 'javascript:alert(1)' }),
      body({ websiteUrl: 'http://shop.example' }),
      body({ status: 'hidden' }),
      body({ extra: true }),
    ];
    for (const b of bad) {
      const res = await call('post', BASE, admin.cookie, b);
      expect(res.status, JSON.stringify(b)).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION');
    }
    expect(checked).toEqual([]);
    expect(await order()).toEqual([]);
  });

  it('blocks private addresses for logo and website; failed image check → 422', async () => {
    const admin = await member('admin');
    const real = createApp({ ...deps, imageUrlChecker: undefined });
    const privateLogo = await request(real)
      .post(BASE)
      .set('Cookie', admin.cookie)
      .set('X-CSRF-Token', 't')
      .send(body({ logoUrl: 'https://127.0.0.1/logo.png' }));
    expect(privateLogo.status).toBe(422);
    expect(privateLogo.body.error).toMatchObject({
      code: 'IMAGE_URL_INVALID',
      details: { field: 'logoUrl', reason: 'forbidden_address' },
    });
    for (const websiteUrl of [
      'https://10.0.0.5/',
      'https://localhost/',
      'https://u:p@shop.example/',
      'https://[::1]/',
      'https://[fe80::1]/',
      'https://[fd00::5]/',
      'https://169.254.169.254/',
      'https://shop.internal/',
    ]) {
      const res = await call('post', BASE, admin.cookie, body({ websiteUrl }));
      expect(res.status, websiteUrl).toBe(422);
      expect(res.body.error).toMatchObject({
        code: 'IMAGE_URL_INVALID',
        details: { field: 'websiteUrl', reason: 'forbidden_address' },
      });
    }
    const notImage = await call(
      'post',
      BASE,
      admin.cookie,
      body({ logoUrl: 'https://img.example/bad-not_image.png' }),
    );
    expect(notImage.status).toBe(422);
    expect(notImage.body.error.details).toEqual({ field: 'logoUrl', reason: 'not_image' });
    expect(await order()).toEqual([]);
    expect(await db.select().from(moderationLog)).toEqual([]);
  });

  it('logo checks share the image-check rate limit', async () => {
    const admin = await member('admin');
    let last = 0;
    for (let i = 0; i < 21; i++) {
      last = (await call('post', BASE, admin.cookie, body({ name: `S${i}` }))).status;
    }
    expect(last).toBe(429);
  });
});
