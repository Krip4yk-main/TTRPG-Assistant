import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { and, eq } from 'drizzle-orm';
import { createApp } from '../../src/app.js';
import {
  gmBlacklist,
  games,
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
const { userWithAge, call, createGame } = harness(deps, app);
const day = (offset: number) => todayKyiv(new Date(Date.now() + offset * 86_400_000));

beforeEach(async () => {
  await redis.flushdb();
  await resetDb(db);
});
afterAll(async () => {
  await redis.flushdb();
  await closeDeps(deps);
});

async function person(nick: string) {
  const u = await userWithAge(30, nick);
  const [row] = await db.select().from(users).where(eq(users.id, u.id));
  return { ...u, publicId: row!.publicId, nickname: row!.nickname! };
}

/** Клуб із власником і живою співпрацею «клуб». */
async function club(name: string, ownerId: number, live = true) {
  const [p] = await db
    .insert(partners)
    .values({ name, kind: 'club', city: 'Львів', ownerUserId: ownerId })
    .$returningId();
  const [s] = await db
    .insert(partnerships)
    .values({
      partnerId: p!.id,
      type: 'club',
      status: live ? 'active' : 'draft',
      startsOn: day(-1),
    })
    .$returningId();
  return { id: p!.id, shipId: s!.id };
}

async function joined(
  clubId: number,
  owner: { cookie: string },
  gm: { cookie: string; nickname: string },
) {
  expect(
    (await call('post', `/api/clubs/${clubId}/gms`, owner.cookie, { nickname: gm.nickname }))
      .status,
  ).toBe(200);
  expect((await call('post', `/api/clubs/${clubId}/accept`, gm.cookie)).status).toBe(200);
}

describe('admin: club owner', () => {
  it('sets the owner by nickname; unknown people are rejected', async () => {
    const admin = await person('adminclub');
    await db.update(users).set({ role: 'admin' }).where(eq(users.id, admin.id));
    const owner = await person('clubowner');
    const created = await call('post', '/api/admin/partners', admin.cookie, {
      name: 'Дракон',
      kind: 'club',
      owner: owner.nickname,
    });
    expect(created.status).toBe(201);
    expect(created.body.owner).toEqual({ publicId: owner.publicId, nickname: owner.nickname });
    const bad = await call('patch', `/api/admin/partners/${created.body.id}`, admin.cookie, {
      owner: 'nobody-here',
    });
    expect(bad.status).toBe(400);
    const cleared = await call('patch', `/api/admin/partners/${created.body.id}`, admin.cookie, {
      owner: '',
    });
    expect(cleared.body.owner).toBeNull();
  });
});

describe('club owner and GMs', () => {
  it('owner invites, GM accepts or declines; both get notified; me.clubs shows the menu', async () => {
    const owner = await person('owner1');
    const gm = await person('gmone');
    const other = await person('gmtwo');
    const { id } = await club('Дракон', owner.id);

    const invited = await call('post', `/api/clubs/${id}/gms`, owner.cookie, {
      nickname: gm.nickname,
    });
    expect(invited.status).toBe(200);
    expect(invited.body.items[0].gms).toEqual([
      expect.objectContaining({
        gm: expect.objectContaining({ publicId: gm.publicId }),
        status: 'invited',
      }),
    ]);
    const [note] = await db.select().from(notifications).where(eq(notifications.userId, gm.id));
    expect(note).toMatchObject({ type: 'club.gm_invited' });
    expect(note!.payload).toMatchObject({
      partnerName: 'Дракон',
      actor: { publicId: owner.publicId },
    });

    const me = await request(app).get('/api/me').set('Cookie', gm.cookie);
    expect(me.body.clubs).toBe(true);
    const stranger = await person('nobodyclub');
    expect(
      (await request(app).get('/api/me').set('Cookie', stranger.cookie)).body.clubs,
    ).toBeUndefined();

    const list = await call('get', '/api/clubs/memberships', gm.cookie);
    expect(list.body.items).toEqual([
      expect.objectContaining({
        club: expect.objectContaining({ id, name: 'Дракон' }),
        status: 'invited',
        live: true,
      }),
    ]);
    const accepted = await call('post', `/api/clubs/${id}/accept`, gm.cookie);
    expect(accepted.body.items[0].status).toBe('accepted');
    const answer = await db
      .select()
      .from(notifications)
      .where(and(eq(notifications.userId, owner.id), eq(notifications.type, 'club.gm_answered')));
    expect(answer[0]!.payload).toMatchObject({ accepted: true });

    await call('post', `/api/clubs/${id}/gms`, owner.cookie, { nickname: other.nickname });
    const declined = await call('post', `/api/clubs/${id}/decline`, other.cookie);
    expect(declined.body.items).toEqual([]);
    // Відповісти вдруге не можна.
    expect((await call('post', `/api/clubs/${id}/accept`, other.cookie)).status).toBe(404);
  });

  it('only the owner manages the club; the owner may add themself at once', async () => {
    const owner = await person('owner2');
    const intruder = await person('intruder');
    const { id } = await club('Дракон', owner.id);
    expect(
      (await call('post', `/api/clubs/${id}/gms`, intruder.cookie, { nickname: 'owner2' })).status,
    ).toBe(404);
    expect(
      (await call('post', `/api/clubs/${id}/gms`, owner.cookie, { nickname: 'ghost' })).status,
    ).toBe(404);
    const self = await call('post', `/api/clubs/${id}/gms`, owner.cookie, {
      nickname: owner.nickname,
    });
    expect(self.body.items[0].gms[0].status).toBe('accepted');
    const removed = await call('delete', `/api/clubs/${id}/gms/${owner.publicId}`, owner.cookie);
    expect(removed.body.items[0].gms).toEqual([]);
  });
});

describe('join requests', () => {
  it('a GM asks to join; the owner accepts or declines; both are notified', async () => {
    const owner = await person('owner9');
    const gm = await person('gmten');
    const { id } = await club('Дракон', owner.id);
    const live = await call('get', '/api/clubs/live', gm.cookie);
    expect(live.body.items).toEqual([
      expect.objectContaining({ club: expect.objectContaining({ id, name: 'Дракон' }) }),
    ]);
    const req = await call('post', `/api/clubs/${id}/request`, gm.cookie);
    expect(req.status).toBe(200);
    expect(req.body.items[0].myStatus).toBe('requested');
    const [toOwner] = await db
      .select()
      .from(notifications)
      .where(and(eq(notifications.userId, owner.id), eq(notifications.type, 'club.gm_requested')));
    expect(toOwner!.payload).toMatchObject({
      partnerName: 'Дракон',
      actor: { publicId: gm.publicId },
    });
    const ownerView = await call('get', '/api/clubs/mine', owner.cookie);
    expect(ownerView.body.items[0].gms[0]).toMatchObject({ status: 'requested' });
    // Хтось інший відповісти не може.
    const intruder = await person('intruder2');
    expect(
      (await call('post', `/api/clubs/${id}/gms/${gm.publicId}/accept`, intruder.cookie)).status,
    ).toBe(404);
    const ok = await call('post', `/api/clubs/${id}/gms/${gm.publicId}/accept`, owner.cookie);
    expect(ok.body.items[0].gms[0].status).toBe('accepted');
    const [toGm] = await db
      .select()
      .from(notifications)
      .where(and(eq(notifications.userId, gm.id), eq(notifications.type, 'club.request_answered')));
    expect(toGm!.payload).toMatchObject({ accepted: true });
    // Уже майстер — повторна заявка нічого не змінює.
    expect((await call('post', `/api/clubs/${id}/request`, gm.cookie)).body.items[0].myStatus).toBe(
      'accepted',
    );
  });

  it('a GM can cancel their request and send it again; declined waits 30 days', async () => {
    const owner = await person('owner10');
    const gm = await person('gmeleven');
    const { id } = await club('Дракон', owner.id);
    await call('post', `/api/clubs/${id}/request`, gm.cookie);
    await call('delete', `/api/clubs/${id}/membership`, gm.cookie);
    expect((await call('post', `/api/clubs/${id}/request`, gm.cookie)).status).toBe(200);
    await call('post', `/api/clubs/${id}/gms/${gm.publicId}/decline`, owner.cookie);
    expect((await call('post', `/api/clubs/${id}/request`, gm.cookie)).status).toBe(429);
  });
});

describe('invite limits', () => {
  it('no invite spam: declined waits 30 days, removed waits a day; blocked people look unknown', async () => {
    const owner = await person('owner6');
    const gm = await person('gmsix');
    const { id } = await club('Дракон', owner.id);
    await call('post', `/api/clubs/${id}/gms`, owner.cookie, { nickname: gm.nickname });
    await call('post', `/api/clubs/${id}/decline`, gm.cookie);
    const again = await call('post', `/api/clubs/${id}/gms`, owner.cookie, {
      nickname: gm.nickname,
    });
    expect(again.status).toBe(429);
    const other = await person('gmseven');
    await call('post', `/api/clubs/${id}/gms`, owner.cookie, { nickname: other.nickname });
    await call('delete', `/api/clubs/${id}/gms/${other.publicId}`, owner.cookie);
    expect(
      (await call('post', `/api/clubs/${id}/gms`, owner.cookie, { nickname: other.nickname }))
        .status,
    ).toBe(429);
    const invites = await db
      .select()
      .from(notifications)
      .where(eq(notifications.type, 'club.gm_invited'));
    expect(invites).toHaveLength(2);

    const blocker = await person('blocker');
    await db.insert(gmBlacklist).values({ gmUserId: blocker.id, userId: owner.id });
    const blocked = await call('post', `/api/clubs/${id}/gms`, owner.cookie, {
      nickname: blocker.nickname,
    });
    expect(blocked.status).toBe(404);
  });

  it('a club without a live partnership cannot invite', async () => {
    const owner = await person('owner7');
    const gm = await person('gmeight');
    const { id } = await club('Сон', owner.id, false);
    expect(
      (await call('post', `/api/clubs/${id}/gms`, owner.cookie, { nickname: gm.nickname })).status,
    ).toBe(400);
  });
});

describe('game clubs', () => {
  it('the GM picks a main and partner clubs only among accepted live clubs', async () => {
    const owner = await person('owner3');
    const gm = await person('gmthree');
    const a = await club('Арка', owner.id);
    const b = await club('Брама', owner.id);
    const notLive = await club('Сон', owner.id);
    const notMine = await club('Чужий', owner.id);
    await joined(a.id, owner, gm);
    await joined(b.id, owner, gm);
    await joined(notLive.id, owner, gm);
    // Співпраця «Сону» закінчилась уже після того, як майстер приєднався.
    await db
      .update(partnerships)
      .set({ status: 'ended' })
      .where(eq(partnerships.id, notLive.shipId));
    const gameId = await createGame(gm.cookie, {}, true);

    const opts = await call('get', '/api/clubs/options', gm.cookie);
    expect(opts.body.options.map((o: { name: string }) => o.name)).toEqual(['Арка', 'Брама']);
    // Партнерські — будь-які клуби з живою співпрацею, навіть де майстер не в клубі.
    expect(opts.body.partnerOptions.map((o: { name: string }) => o.name)).toEqual([
      'Арка',
      'Брама',
      'Чужий',
    ]);

    for (const bad of [
      { mainId: notMine.id, partnerIds: [] },
      { mainId: notLive.id, partnerIds: [] },
      { mainId: a.id, partnerIds: [notLive.id] },
      { mainId: null, partnerIds: [a.id] },
      { mainId: a.id, partnerIds: [a.id] },
    ]) {
      expect((await call('put', `/api/games/${gameId}/clubs`, gm.cookie, bad)).status).toBe(400);
    }
    const set = await call('put', `/api/games/${gameId}/clubs`, gm.cookie, {
      mainId: a.id,
      partnerIds: [b.id],
    });
    expect(set.status).toBe(200);
    expect(set.body).toMatchObject({ mainId: a.id, partnerIds: [b.id] });

    const other = await person('notgm');
    expect(
      (
        await call('put', `/api/games/${gameId}/clubs`, other.cookie, {
          mainId: null,
          partnerIds: [],
        })
      ).status,
    ).toBe(403);

    const view = await request(app).get(`/api/games/${gameId}`);
    expect(view.body.clubs).toEqual({
      main: { id: a.id, name: 'Арка' },
      partners: [{ id: b.id, name: 'Брама' }],
    });

    const search = await call('post', '/api/games/search', undefined, {});
    expect(search.body.items[0].club).toEqual({ id: a.id, name: 'Арка' });
    const byClub = await call('post', '/api/games/search', undefined, { clubId: b.id });
    expect(byClub.body.items.map((g: { id: number }) => g.id)).toEqual([gameId]);
    const none = await call('post', '/api/games/search', undefined, { clubId: notMine.id });
    expect(none.body.items).toEqual([]);
    // Чужий клуб партнерським — можна; на сторінці й у пошуку видно.
    const withForeign = await call('put', `/api/games/${gameId}/clubs`, gm.cookie, {
      mainId: a.id,
      partnerIds: [b.id, notMine.id],
    });
    expect(withForeign.status).toBe(200);
    expect((await request(app).get(`/api/games/${gameId}`)).body.clubs.partners).toHaveLength(2);
    const byForeign = await call('post', '/api/games/search', undefined, { clubId: notMine.id });
    expect(byForeign.body.items.map((g: { id: number }) => g.id)).toEqual([gameId]);

    const pub = await request(app).get('/api/partners');
    expect(pub.status).toBe(200);
  });

  it('when the partnership ends, recruiting games lose the mark, started ones keep it', async () => {
    const owner = await person('owner4');
    const gm = await person('gmfour');
    const a = await club('Арка', owner.id);
    await joined(a.id, owner, gm);
    const recruiting = await createGame(gm.cookie, {}, true);
    const started = await createGame(gm.cookie, {}, true);
    for (const g of [recruiting, started]) {
      await call('put', `/api/games/${g}/clubs`, gm.cookie, { mainId: a.id, partnerIds: [] });
    }
    await db.update(games).set({ status: 'started' }).where(eq(games.id, started));
    await db.update(partnerships).set({ status: 'ended' }).where(eq(partnerships.id, a.shipId));

    expect((await request(app).get(`/api/games/${recruiting}`)).body.clubs).toBeUndefined();
    expect((await request(app).get(`/api/games/${started}`)).body.clubs?.main?.name).toBe('Арка');
    // Форма майстра й далі показує обране (щоб не загубити при збереженні).
    const form = await call('get', `/api/games/${recruiting}/clubs`, gm.cookie);
    expect(form.body.mainId).toBe(a.id);
    // Поновили співпрацю — позначка повертається.
    await db.update(partnerships).set({ status: 'active' }).where(eq(partnerships.id, a.shipId));
    expect((await request(app).get(`/api/games/${recruiting}`)).body.clubs?.main?.name).toBe(
      'Арка',
    );
    // Майстер вийшов із клубу — так само: не початі без позначки.
    await call('delete', `/api/clubs/${a.id}/membership`, gm.cookie);
    expect((await request(app).get(`/api/games/${recruiting}`)).body.clubs).toBeUndefined();
    expect((await request(app).get(`/api/games/${started}`)).body.clubs?.main?.name).toBe('Арка');
  });

  it('a started game cannot get new clubs, but can drop old ones', async () => {
    const owner = await person('owner8');
    const gm = await person('gmnine');
    const a = await club('Арка', owner.id);
    await joined(a.id, owner, gm);
    const gameId = await createGame(gm.cookie, {}, true);
    await db.update(games).set({ status: 'started' }).where(eq(games.id, gameId));
    expect(
      (await call('put', `/api/games/${gameId}/clubs`, gm.cookie, { mainId: a.id, partnerIds: [] }))
        .status,
    ).toBe(400);
    expect((await request(app).get(`/api/clubs/${a.id}`)).body).toEqual({ id: a.id, name: 'Арка' });
    expect((await request(app).get('/api/clubs/999999')).status).toBe(404);
  });

  it('public partners list marks live clubs', async () => {
    const owner = await person('owner5');
    const a = await club('Арка', owner.id);
    await db
      .insert(partnerships)
      .values({ partnerId: a.id, type: 'listing', status: 'active', startsOn: day(-1) });
    const res = await request(app).get('/api/partners');
    expect(res.body.items[0]).toMatchObject({ name: 'Арка', club: true });
  });
});
