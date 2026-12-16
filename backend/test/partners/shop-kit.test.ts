import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { eq } from 'drizzle-orm';
import { createApp } from '../../src/app.js';
import {
  gameSystems,
  games,
  moderationLog,
  partnerItemClicks,
  partners,
  partnerships,
  users,
} from '../../src/db/schema/index.js';
import { todayKyiv } from '../../src/partners/partners.service.js';
import { closeDeps, resetDb, testDeps } from '../helpers.js';
import { harness } from '../games/fixtures.js';

const deps = await testDeps();
const { db, redis } = deps;
const app = createApp(deps);
const { userWithAge, call, createGame, catalogIds } = harness(deps, app);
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

async function admin() {
  const u = await userWithAge(30, `adm${Math.random().toString(36).slice(2, 7)}`);
  await db.update(users).set({ role: 'admin' }).where(eq(users.id, u.id));
  return u;
}

async function shop(name: string, city: string | null, status: 'active' | 'paused' = 'active') {
  const [p] = await db.insert(partners).values({ name, kind: 'shop', city }).$returningId();
  await db
    .insert(partnerships)
    .values({ partnerId: p!.id, type: 'shop_kit', status, startsOn: day(-1) });
  return p!.id;
}

async function otherSystem(): Promise<number> {
  const { systemId } = await catalogIds();
  const [s] = await db.select({ id: gameSystems.id }).from(gameSystems);
  const rows = await db.select({ id: gameSystems.id }).from(gameSystems);
  return rows.find((r) => r.id !== systemId)?.id ?? s!.id;
}

describe('admin partner items', () => {
  it('creates, edits and deletes items with systems; validates systems and urls', async () => {
    const a = await admin();
    const { systemId } = await catalogIds();
    const id = await shop('Кубик', 'Львів');
    const created = await call('post', `/api/admin/partners/${id}/items`, a.cookie, {
      name: 'Книга гравця',
      kind: 'rulebook',
      url: 'https://shop.example/phb',
      systemIds: [systemId, systemId],
    });
    expect(created.status).toBe(201);
    expect(created.body.items).toEqual([
      {
        id: expect.any(Number),
        name: 'Книга гравця',
        kind: 'rulebook',
        url: 'https://shop.example/phb',
        inStock: true,
        systemIds: [systemId],
        clicks30: 0,
      },
    ]);
    const itemId = created.body.items[0].id as number;

    for (const bad of [
      { name: 'X', kind: 'dice', url: 'https://shop.example/x', systemIds: [999999] },
      { name: 'X', kind: 'dice', url: 'http://shop.example/x', systemIds: [systemId] },
      { name: 'X', kind: 'dice', url: 'https://shop.example/x', systemIds: [] },
    ]) {
      expect((await call('post', `/api/admin/partners/${id}/items`, a.cookie, bad)).status).toBe(
        400,
      );
    }

    const other = await otherSystem();
    const patched = await call('patch', `/api/admin/partner-items/${itemId}`, a.cookie, {
      inStock: false,
      systemIds: [other],
    });
    expect(patched.status).toBe(200);
    expect(patched.body.items[0]).toMatchObject({ inStock: false, systemIds: [other] });

    const removed = await call('delete', `/api/admin/partner-items/${itemId}`, a.cookie);
    expect(removed.body.items).toEqual([]);
    const actions = (await db.select().from(moderationLog)).map((l) => l.action);
    expect(actions).toEqual([
      'partner_items.create',
      'partner_items.update',
      'partner_items.delete',
    ]);
  });

  it('only admins manage items', async () => {
    const u = await userWithAge(30, 'plain');
    const id = await shop('Кубик', null);
    const { systemId } = await catalogIds();
    const res = await call('post', `/api/admin/partners/${id}/items`, u.cookie, {
      name: 'X',
      kind: 'dice',
      url: 'https://shop.example/x',
      systemIds: [systemId],
    });
    expect(res.status).toBe(403);
  });
});

describe('game shop kit', () => {
  async function setup() {
    const a = await admin();
    const gm = await userWithAge(30, 'gmshop');
    const { systemId } = await catalogIds();
    const gameId = await createGame(
      gm.cookie,
      { format: 'offline', city: 'Львів', platform: null },
      true,
    );
    const addItem = (partnerId: number, body: Record<string, unknown>) =>
      call('post', `/api/admin/partners/${partnerId}/items`, a.cookie, {
        kind: 'dice',
        url: 'https://shop.example/x',
        systemIds: [systemId],
        ...body,
      });
    return { a, gm, gameId, systemId, addItem };
  }

  it('shows in-stock items of live shops for the game system, local shops first', async () => {
    const { gameId, addItem } = await setup();
    const kyiv = await shop('Аркан', 'Київ');
    const lviv = await shop('Ящик', 'Львів');
    const paused = await shop('Пауза', 'Львів', 'paused');
    await addItem(kyiv, { name: 'Кубики' });
    await addItem(lviv, { name: 'Стартовий набір', kind: 'set' });
    await addItem(lviv, { name: 'Немає', inStock: false });
    await addItem(paused, { name: 'Прихований' });
    await addItem(kyiv, { name: 'Інша система', systemIds: [await otherSystem()] });

    const res = await request(app).get(`/api/games/${gameId}/shop-kit`);
    expect(res.status).toBe(200);
    expect(res.body.hidden).toBe(false);
    expect(res.body.canHide).toBe(false);
    expect(
      res.body.shops.map((s: { partner: { name: string }; items: { name: string }[] }) => [
        s.partner.name,
        s.items.map((i) => i.name),
      ]),
    ).toEqual([
      ['Ящик', ['Стартовий набір']],
      ['Аркан', ['Кубики']],
    ]);
    expect(JSON.stringify(res.body)).not.toContain('https://shop.example');
  });

  it('the GM can hide the block; others then see nothing', async () => {
    const { gm, gameId, addItem } = await setup();
    await addItem(await shop('Ящик', 'Львів'), { name: 'Кубики' });
    const [before] = await db.select().from(games).where(eq(games.id, gameId));
    const stranger = await userWithAge(30, 'stranger');
    expect(
      (await call('put', `/api/games/${gameId}/shop-kit`, stranger.cookie, { hidden: true }))
        .status,
    ).toBe(403);
    const hidden = await call('put', `/api/games/${gameId}/shop-kit`, gm.cookie, { hidden: true });
    expect(hidden.body).toMatchObject({ hidden: true, canHide: true });
    expect(hidden.body.shops).toHaveLength(1);
    const guest = await request(app).get(`/api/games/${gameId}/shop-kit`);
    expect(guest.body).toEqual({ hidden: true, canHide: false, shops: [] });
    const [g] = await db.select().from(games).where(eq(games.id, gameId));
    expect(g!.shopKitHidden).toBe(true);
    // Ховання блоку — не «оновлення гри» для гравців.
    expect(g!.updatedAt.getTime()).toBe(before!.updatedAt.getTime());
  });

  it('a click redirects to the shop and counts the day; dead items are 404', async () => {
    const { a, gameId, addItem } = await setup();
    const id = await shop('Ящик', 'Львів');
    const created = await addItem(id, { name: 'Кубики', url: 'https://shop.example/dice' });
    const itemId = created.body.items[0].id as number;
    expect((await request(app).get(`/api/games/${gameId}/shop-kit`)).body.shops).toHaveLength(1);

    const go = await request(app).get(`/api/partner-items/${itemId}/go`);
    expect(go.status).toBe(302);
    expect(go.headers.location).toBe('https://shop.example/dice');
    expect(go.headers['set-cookie']).toBeUndefined();
    await request(app).get(`/api/partner-items/${itemId}/go`);
    const [c] = await db.select().from(partnerItemClicks);
    expect(c).toMatchObject({ itemId, day: day(0), clicks: 2 });
    const list = await call('get', '/api/admin/partners', a.cookie);
    expect(list.body.items[0].items[0].clicks30).toBe(2);

    await call('patch', `/api/admin/partner-items/${itemId}`, a.cookie, { inStock: false });
    expect((await request(app).get(`/api/partner-items/${itemId}/go`)).status).toBe(404);
    expect((await request(app).get('/api/partner-items/999999/go')).status).toBe(404);
  });

  it('bots and prefetch follow the link but are not counted', async () => {
    const { addItem } = await setup();
    const id = await shop('Ящик', 'Львів');
    const itemId = (await addItem(id, { name: 'Кубики' })).body.items[0].id as number;
    const bot = await request(app)
      .get(`/api/partner-items/${itemId}/go`)
      .set('User-Agent', 'TelegramBot (like TwitterBot)');
    expect(bot.status).toBe(302);
    await request(app).get(`/api/partner-items/${itemId}/go`).set('Sec-Purpose', 'prefetch');
    await request(app).head(`/api/partner-items/${itemId}/go`);
    expect(await db.select().from(partnerItemClicks)).toEqual([]);
  });

  it('draft games are 404 for others; age-restricted games show no block to guests', async () => {
    const { gm, addItem, systemId } = await setup();
    await addItem(await shop('Ящик', 'Львів'), { name: 'Кубики' });
    const draft = await createGame(gm.cookie, { systemId });
    expect((await request(app).get(`/api/games/${draft}/shop-kit`)).status).toBe(404);
    expect((await call('get', `/api/games/${draft}/shop-kit`, gm.cookie)).status).toBe(200);
    const adult = await createGame(gm.cookie, { systemId, ageRating: '18+' }, true);
    expect((await request(app).get(`/api/games/${adult}/shop-kit`)).body.shops).toEqual([]);
  });

  it('public config tells whether any shop kit is live', async () => {
    expect((await request(app).get('/api/public-config')).body.shopKit).toBe(false);
    await shop('Ящик', null);
    await redis.flushdb();
    expect((await request(app).get('/api/public-config')).body.shopKit).toBe(true);
  });
});
