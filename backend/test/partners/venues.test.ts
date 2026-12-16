import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { and, eq } from 'drizzle-orm';
import { createApp } from '../../src/app.js';
import {
  games,
  notifications,
  partners,
  partnerships,
  users,
  venues,
} from '../../src/db/schema/index.js';
import { todayKyiv } from '../../src/partners/partners.service.js';
import { closeDeps, resetDb, testDeps } from '../helpers.js';
import { harness } from '../games/fixtures.js';

const deps = await testDeps();
const { db, redis } = deps;
const app = createApp(deps);
const { userWithAge, call, createGame } = harness(deps, app);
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

async function person(nick: string) {
  const u = await userWithAge(30, nick);
  const [row] = await db.select().from(users).where(eq(users.id, u.id));
  return { ...u, publicId: row!.publicId, nickname: row!.nickname! };
}

async function venue(name: string, city: string, ownerId: number, live = true) {
  const [p] = await db
    .insert(partners)
    .values({ name, kind: 'venue', city, ownerUserId: ownerId })
    .$returningId();
  const [s] = await db
    .insert(partnerships)
    .values({
      partnerId: p!.id,
      type: 'venue',
      status: live ? 'active' : 'draft',
      startsOn: day(-1),
    })
    .$returningId();
  return { id: p!.id, shipId: s!.id };
}

const PHONE = '+380 67 123 45 67';
const offline = { format: 'offline', city: 'Львів', platform: null };

describe('venues', () => {
  it('the owner fills the venue; only owners may', async () => {
    const owner = await person('vowner');
    const other = await person('vother');
    const { id } = await venue('Таверна', 'Львів', owner.id);
    expect((await call('get', `/api/clubs/${id}/venue`, owner.cookie)).body.venue).toBeNull();
    const saved = await call('put', `/api/clubs/${id}/venue`, owner.cookie, {
      address: 'вул. Сонячна, 5',
      hours: 'пн–пт 12:00–23:00',
      tablesCount: 6,
    });
    expect(saved.body.venue).toMatchObject({
      address: 'вул. Сонячна, 5',
      tablesCount: 6,
      stale: false,
    });
    expect(
      (await call('put', `/api/clubs/${id}/venue`, other.cookie, { address: 'x' })).status,
    ).toBe(404);
  });

  it('GM requests a table; the venue confirms or declines; both are notified', async () => {
    const owner = await person('vowner2');
    const gm = await person('vgm');
    const { id } = await venue('Таверна', 'Львів', owner.id);
    await call('put', `/api/clubs/${id}/venue`, owner.cookie, { address: 'вул. Сонячна, 5' });
    await venue('Київський', 'Київ', owner.id);
    const gameId = await createGame(gm.cookie, offline, true);

    const choice = await call('get', `/api/games/${gameId}/venue`, gm.cookie);
    expect(choice.body.options.map((o: { name: string }) => o.name)).toEqual(['Таверна']);
    const set = await call('put', `/api/games/${gameId}/venue`, gm.cookie, {
      venueId: id,
      phone: PHONE,
      note: 'Потрібен стіл на 5',
    });
    expect(set.body.current).toMatchObject({ status: 'requested', note: 'Потрібен стіл на 5' });
    const [toOwner] = await db
      .select()
      .from(notifications)
      .where(
        and(eq(notifications.userId, owner.id), eq(notifications.type, 'venue.table_requested')),
      );
    expect(toOwner!.payload).toMatchObject({ gameId, partnerName: 'Таверна' });

    const ownerView = await call('get', `/api/clubs/${id}/venue`, owner.cookie);
    expect(ownerView.body.requests).toEqual([
      expect.objectContaining({ gameId, status: 'requested', note: 'Потрібен стіл на 5' }),
    ]);
    // Гість бачить заклад «чекає», без примітки.
    const guest = await request(app).get(`/api/games/${gameId}`);
    expect(guest.body.venue).toMatchObject({ status: 'requested', note: '' });

    await call('post', `/api/clubs/${id}/venue/requests/${gameId}`, owner.cookie, {
      confirm: false,
      answer: 'Зайнято на свята',
    });
    expect((await request(app).get(`/api/games/${gameId}`)).body.venue).toBeUndefined();
    const gmView = await call('get', `/api/games/${gameId}`, gm.cookie);
    expect(gmView.body.venue).toMatchObject({ status: 'declined', answer: 'Зайнято на свята' });
    const [toGm] = await db
      .select()
      .from(notifications)
      .where(and(eq(notifications.userId, gm.id), eq(notifications.type, 'venue.table_answered')));
    expect(toGm!.payload).toMatchObject({ accepted: false, reason: 'Зайнято на свята' });

    // Інший запит — і підтвердження.
    await call('put', `/api/games/${gameId}/venue`, gm.cookie, { venueId: null });
    await call('put', `/api/games/${gameId}/venue`, gm.cookie, { venueId: id, phone: PHONE });
    await call('post', `/api/clubs/${id}/venue/requests/${gameId}`, owner.cookie, {
      confirm: true,
    });
    expect((await request(app).get(`/api/games/${gameId}`)).body.venue.status).toBe('confirmed');
  });

  it('a table request needs a phone; the venue sees it, other players do not', async () => {
    const owner = await person('vphone');
    const gm = await person('vphonegm');
    const { id } = await venue('Таверна', 'Львів', owner.id);
    await call('put', `/api/clubs/${id}/venue`, owner.cookie, { address: 'вул. Сонячна, 5' });
    const gameId = await createGame(gm.cookie, offline, true);
    expect(
      (await call('put', `/api/games/${gameId}/venue`, gm.cookie, { venueId: id })).status,
    ).toBe(400);
    await call('put', `/api/games/${gameId}/venue`, gm.cookie, { venueId: id, phone: PHONE });
    const owned = await call('get', `/api/clubs/${id}/venue`, owner.cookie);
    expect(owned.body.requests[0].phone).toBe(PHONE);
    expect((await call('get', `/api/games/${gameId}/venue`, gm.cookie)).body.current.phone).toBe(
      PHONE,
    );
    // Інший гравець — без телефону.
    await call('post', `/api/clubs/${id}/venue/requests/${gameId}`, owner.cookie, {
      confirm: true,
    });
    const other = await person('vphoneother');
    const seen = await call('get', `/api/games/${gameId}`, other.cookie);
    expect(seen.body.venue).toBeTruthy();
    expect(JSON.stringify(seen.body)).not.toContain('123 45 67');
  });

  it('online games, other cities, stale data and other GMs are refused', async () => {
    const owner = await person('vowner3');
    const gm = await person('vgm3');
    const { id } = await venue('Таверна', 'Львів', owner.id);
    await call('put', `/api/clubs/${id}/venue`, owner.cookie, { address: 'вул. Сонячна, 5' });
    const online = await createGame(gm.cookie, {}, true);
    expect(
      (await call('put', `/api/games/${online}/venue`, gm.cookie, { venueId: id, phone: PHONE }))
        .status,
    ).toBe(400);
    const kyiv = await createGame(gm.cookie, { ...offline, city: 'Київ' }, true);
    expect(
      (await call('put', `/api/games/${kyiv}/venue`, gm.cookie, { venueId: id, phone: PHONE }))
        .status,
    ).toBe(400);
    const lviv = await createGame(gm.cookie, offline, true);
    const stranger = await person('vstranger');
    expect(
      (
        await call('put', `/api/games/${lviv}/venue`, stranger.cookie, {
          venueId: id,
          phone: PHONE,
        })
      ).status,
    ).toBe(403);
    // Дані 31 день — «перевірте», 91 день — зникає з вибору.
    await db.update(venues).set({ dataUpdatedAt: new Date(Date.now() - 31 * DAY) });
    const stale = await call('get', `/api/games/${lviv}/venue`, gm.cookie);
    expect(stale.body.options[0].stale).toBe(true);
    await db.update(venues).set({ dataUpdatedAt: new Date(Date.now() - 91 * DAY) });
    expect((await call('get', `/api/games/${lviv}/venue`, gm.cookie)).body.options).toEqual([]);
    await call('post', `/api/clubs/${id}/venue/fresh`, owner.cookie);
    expect((await call('get', `/api/games/${lviv}/venue`, gm.cookie)).body.options).toHaveLength(1);
  });

  it('re-request after a decline; switching away tells the old venue; online games drop it', async () => {
    const owner = await person('vowner5');
    const gm = await person('vgm5');
    const a = await venue('Таверна', 'Львів', owner.id);
    const b = await venue('Підвал', 'Львів', owner.id);
    for (const v of [a, b]) {
      await call('put', `/api/clubs/${v.id}/venue`, owner.cookie, { address: 'вул. 1' });
    }
    const gameId = await createGame(gm.cookie, offline, true);
    await call('put', `/api/games/${gameId}/venue`, gm.cookie, { venueId: a.id, phone: PHONE });
    await call('post', `/api/clubs/${a.id}/venue/requests/${gameId}`, owner.cookie, {
      confirm: false,
    });
    const again = await call('put', `/api/games/${gameId}/venue`, gm.cookie, {
      venueId: a.id,
      phone: PHONE,
    });
    expect(again.body.current.status).toBe('requested');
    const requests = await db
      .select()
      .from(notifications)
      .where(
        and(eq(notifications.userId, owner.id), eq(notifications.type, 'venue.table_requested')),
      );
    expect(requests).toHaveLength(2);
    expect(requests[0]!.payload).toMatchObject({ partnerId: a.id });

    await call('put', `/api/games/${gameId}/venue`, gm.cookie, { venueId: b.id, phone: PHONE });
    const released = await db
      .select()
      .from(notifications)
      .where(
        and(eq(notifications.userId, owner.id), eq(notifications.type, 'venue.table_released')),
      );
    expect(released).toHaveLength(1);
    expect(released[0]!.payload).toMatchObject({ partnerId: a.id });

    // Гра пішла в онлайн — заклад зі сторінки й зі списку власника зникає.
    await db.update(games).set({ format: 'online', city: null }).where(eq(games.id, gameId));
    expect((await request(app).get(`/api/games/${gameId}`)).body.venue).toBeUndefined();
    expect((await call('get', `/api/clubs/${b.id}/venue`, owner.cookie)).body.requests).toEqual([]);
  });

  it('partnership ended: recruiting games lose the venue, started ones keep it', async () => {
    const owner = await person('vowner4');
    const gm = await person('vgm4');
    const { id, shipId } = await venue('Таверна', 'Львів', owner.id);
    await call('put', `/api/clubs/${id}/venue`, owner.cookie, { address: 'вул. Сонячна, 5' });
    const recruiting = await createGame(gm.cookie, offline, true);
    const started = await createGame(gm.cookie, offline, true);
    for (const g of [recruiting, started]) {
      await call('put', `/api/games/${g}/venue`, gm.cookie, { venueId: id, phone: PHONE });
    }
    await db.update(games).set({ status: 'started' }).where(eq(games.id, started));
    await db.update(partnerships).set({ status: 'ended' }).where(eq(partnerships.id, shipId));
    expect((await request(app).get(`/api/games/${recruiting}`)).body.venue).toBeUndefined();
    expect((await request(app).get(`/api/games/${started}`)).body.venue.venue.name).toBe('Таверна');
  });

  it('quiet hours: owner adds windows; offers match time options in Kyiv; GM can hide them', async () => {
    const owner = await person('qowner');
    const gm = await person('qgm');
    const a = await venue('Таверна', 'Львів', owner.id);
    const b = await venue('Підвал', 'Львів', owner.id);
    for (const v of [a, b]) {
      await call('put', `/api/clubs/${v.id}/venue`, owner.cookie, { address: 'вул. 1' });
    }
    // Субота (5) 12:00–16:00 у «Таверні», субота 15:00–24:00 у «Підвалі».
    const added = await call('post', `/api/clubs/${a.id}/venue/quiet`, owner.cookie, {
      weekday: 5,
      start: '12:00',
      end: '16:00',
      offer: '−20% на напої',
    });
    expect(added.body.venue.quiet).toEqual([
      expect.objectContaining({ weekday: 5, start: '12:00', end: '16:00', offer: '−20% на напої' }),
    ]);
    await call('post', `/api/clubs/${b.id}/venue/quiet`, owner.cookie, {
      weekday: 5,
      start: '15:00',
      end: '24:00',
      offer: 'Стіл безкоштовно',
    });
    expect(
      (
        await call('post', `/api/clubs/${a.id}/venue/quiet`, owner.cookie, {
          weekday: 5,
          start: '16:00',
          end: '12:00',
          offer: 'x',
        })
      ).status,
    ).toBe(400);

    const gameId = await createGame(gm.cookie, { ...offline, durationMinutes: 240 }, true);
    // Субота 19.12.2026, 14:00 за Києвом = 12:00 UTC; 18:00 Києва = 16:00 UTC; понеділок — нічого.
    const sat14 = '2026-12-19T12:00:00.000Z';
    const sat18 = '2026-12-19T16:00:00.000Z';
    const mon14 = '2026-12-21T12:00:00.000Z';
    const res = await request(app)
      .post(`/api/games/${gameId}/venue-offers`)
      .set('X-CSRF-Token', 't')
      .set('Cookie', 'nri_csrf=t')
      .send({ starts: [sat14, sat18, mon14] });
    expect(res.status).toBe(200);
    expect(
      res.body.items.map((i: { offers: { name: string }[] }) => i.offers.map((o) => o.name)),
    ).toEqual([['Підвал', 'Таверна'], ['Підвал'], []]);
    // Обраний для гри заклад — першим.
    await call('put', `/api/games/${gameId}/venue`, gm.cookie, { venueId: a.id, phone: PHONE });
    const ordered = await call('post', `/api/games/${gameId}/venue-offers`, gm.cookie, {
      starts: [sat14],
    });
    expect(ordered.body.items[0].offers.map((o: { name: string }) => o.name)).toEqual([
      'Таверна',
      'Підвал',
    ]);
    // Тихі години видно й у виборі закладу.
    const choice = await call('get', `/api/games/${gameId}/venue`, gm.cookie);
    expect(choice.body.options.find((o: { id: number }) => o.id === a.id).quiet).toHaveLength(1);

    const stranger = await person('qstranger');
    expect(
      (await call('put', `/api/games/${gameId}/venue-offers`, stranger.cookie, { hidden: true }))
        .status,
    ).toBe(403);
    const hidden = await call('put', `/api/games/${gameId}/venue-offers`, gm.cookie, {
      hidden: true,
    });
    expect(hidden.body).toEqual({ hidden: true });
    const forGuest = await call('post', `/api/games/${gameId}/venue-offers`, undefined, {
      starts: [sat14],
    });
    expect(forGuest.body).toMatchObject({ hidden: true, canHide: false });
    expect(forGuest.body.items[0].offers).toEqual([]);
    const forGm = await call('post', `/api/games/${gameId}/venue-offers`, gm.cookie, {
      starts: [sat14],
    });
    expect(forGm.body.items[0].offers).toHaveLength(2);
  });
});
