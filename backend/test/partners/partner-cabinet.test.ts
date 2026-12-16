import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { createApp } from '../../src/app.js';
import {
  moderationLog,
  notifications,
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
const { userWithAge, call, catalogIds } = harness(deps, app);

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
  const [row] = await db.select().from(users).where(eq(users.id, u.id));
  return { ...u, publicId: row!.publicId, nickname: row!.nickname! };
}

async function partner(ownerId: number, types: string[] = ['listing']) {
  const [p] = await db
    .insert(partners)
    .values({ name: 'Крамниця', kind: 'shop', city: 'Київ', ownerUserId: ownerId })
    .$returningId();
  for (const type of types)
    await db
      .insert(partnerships)
      .values({ partnerId: p!.id, type, status: 'active', startsOn: todayKyiv() });
  return p!.id;
}

describe('partner cabinet', () => {
  it('owner edits the profile: on the site at once, logged, admins notified; menu flag', async () => {
    const owner = await person('pcowner');
    const admin = await person('pcadmin', 'admin');
    const other = await person('pcother');
    const id = await partner(owner.id);
    expect((await call('get', '/api/me', owner.cookie)).body.partnerCabinet).toBe(true);
    expect((await call('get', '/api/me', other.cookie)).body.partnerCabinet).toBeUndefined();
    const cab = await call('get', '/api/partner-cabinet', owner.cookie);
    expect(cab.body.items).toHaveLength(1);
    expect(cab.body.items[0]).toMatchObject({
      role: 'owner',
      canEditProfile: true,
      liveTypes: ['listing'],
    });
    const saved = await call('put', `/api/partner-cabinet/${id}/profile`, owner.cookie, {
      description: 'Кубики й книги правил',
      city: 'Львів',
      logoUrl: null,
      websiteUrl: 'https://shop.example/',
    });
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({ city: 'Львів', description: 'Кубики й книги правил' });
    const pub = await call('get', '/api/partners');
    expect(pub.body.items[0]).toMatchObject({ city: 'Львів', verified: false });
    const notes = await db.select().from(notifications).where(eq(notifications.userId, admin.id));
    expect(notes.map((n) => n.type)).toContain('partner.profile_updated');
    const log = await db
      .select()
      .from(moderationLog)
      .where(eq(moderationLog.action, 'partners.self_update'));
    expect(log).toHaveLength(1);
    expect(
      (
        await call('put', `/api/partner-cabinet/${id}/profile`, other.cookie, {
          description: '',
          city: null,
          logoUrl: null,
          websiteUrl: null,
        })
      ).status,
    ).toBe(404);
  });

  it('team: owner adds coordinators (max 5); rights; coordinator reaches tools, not the team', async () => {
    const owner = await person('pcowner2');
    const coord = await person('pccoord');
    const id = await partner(owner.id, ['listing', 'poster']);
    const added = await call('post', `/api/partner-cabinet/${id}/team`, owner.cookie, {
      handle: coord.nickname,
    });
    expect(added.body.team).toEqual([
      { publicId: coord.publicId, nickname: coord.nickname, canEditProfile: false },
    ]);
    expect((await call('get', '/api/me', coord.cookie)).body.partnerCabinet).toBe(true);
    const view = await call('get', '/api/partner-cabinet', coord.cookie);
    expect(view.body.items[0]).toMatchObject({
      role: 'coordinator',
      canEditProfile: false,
      team: [],
    });
    // Розділи власника (афіша) — так; профіль без права — 403; команда — лише власник.
    expect((await call('get', `/api/clubs/${id}/poster`, coord.cookie)).status).toBe(200);
    const body = { description: 'x', city: null, logoUrl: null, websiteUrl: null };
    expect(
      (await call('put', `/api/partner-cabinet/${id}/profile`, coord.cookie, body)).status,
    ).toBe(403);
    expect(
      (
        await call('post', `/api/partner-cabinet/${id}/team`, coord.cookie, {
          handle: owner.nickname,
        })
      ).status,
    ).toBe(403);
    await call('patch', `/api/partner-cabinet/${id}/team/${coord.publicId}`, owner.cookie, {
      canEditProfile: true,
    });
    expect(
      (await call('put', `/api/partner-cabinet/${id}/profile`, coord.cookie, body)).status,
    ).toBe(200);
    // Координатор виходить сам — кабінету більше немає.
    const left = await call(
      'delete',
      `/api/partner-cabinet/${id}/team/${coord.publicId}`,
      coord.cookie,
    );
    expect(left.body).toEqual({ partner: null });
    expect((await call('get', `/api/clubs/${id}/poster`, coord.cookie)).status).toBe(404);
    for (let i = 0; i < 5; i++) {
      const p = await person(`pcm${i}`);
      await call('post', `/api/partner-cabinet/${id}/team`, owner.cookie, { handle: p.nickname });
    }
    const extra = await person('pcm9');
    expect(
      (
        await call('post', `/api/partner-cabinet/${id}/team`, owner.cookie, {
          handle: extra.nickname,
        })
      ).status,
    ).toBe(400);
  });

  it('coordinator limits: no items without the right, no removing others, no club GM management', async () => {
    const owner = await person('pcowner4');
    const c1 = await person('pcc1');
    const c2 = await person('pcc2');
    const gm = await person('pcgm');
    const id = await partner(owner.id, ['listing', 'shop_kit', 'club']);
    await call('post', `/api/partner-cabinet/${id}/team`, owner.cookie, { handle: c1.nickname });
    await call('post', `/api/partner-cabinet/${id}/team`, owner.cookie, { handle: c2.nickname });
    const { systemId } = await catalogIds();
    const item = {
      name: 'Кубики',
      kind: 'dice',
      url: 'https://shop.example/d',
      systemIds: [systemId],
    };
    expect((await call('post', `/api/partner-cabinet/${id}/items`, c1.cookie, item)).status).toBe(
      403,
    );
    expect(
      (await call('delete', `/api/partner-cabinet/${id}/team/${c2.publicId}`, c1.cookie)).status,
    ).toBe(403);
    // Статус майстра клубу дає лише власник — координатору 404.
    expect(
      (await call('post', `/api/clubs/${id}/gms`, c1.cookie, { nickname: gm.nickname })).status,
    ).toBe(404);
    expect(
      (await call('post', `/api/clubs/${id}/gms`, c1.cookie, { nickname: c1.nickname })).status,
    ).toBe(404);
    // Прибраний власником координатор втрачає розділи одразу.
    await call('delete', `/api/partner-cabinet/${id}/team/${c2.publicId}`, owner.cookie);
    expect((await call('get', `/api/partner-cabinet`, c2.cookie)).body.items).toEqual([]);
  });

  it('items from the cabinet; admin verified mark shows publicly', async () => {
    const owner = await person('pcowner3');
    const admin = await person('pcadmin3', 'admin');
    const id = await partner(owner.id, ['listing', 'shop_kit']);
    const { systemId } = await catalogIds();
    const created = await call('post', `/api/partner-cabinet/${id}/items`, owner.cookie, {
      name: 'Набір кубиків',
      kind: 'dice',
      url: 'https://shop.example/dice',
      systemIds: [systemId],
    });
    expect(created.status).toBe(200);
    expect(created.body.items[0]).toMatchObject({ name: 'Набір кубиків' });
    const itemId = created.body.items[0].id;
    const stranger = await person('pcstr');
    expect(
      (
        await call('patch', `/api/partner-cabinet/items/${itemId}`, stranger.cookie, {
          inStock: false,
        })
      ).status,
    ).toBe(404);
    expect(
      (await call('delete', `/api/partner-cabinet/items/${itemId}`, owner.cookie)).body.items,
    ).toEqual([]);
    await call('patch', `/api/admin/partners/${id}`, admin.cookie, { verified: true });
    expect((await call('get', '/api/partners')).body.items[0].verified).toBe(true);
  });
});
