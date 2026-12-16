import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { and, eq } from 'drizzle-orm';
import { clubEventDates } from '@nri/shared';
import { createApp } from '../../src/app.js';
import {
  clubGms,
  notifications,
  partners,
  partnerships,
  users,
} from '../../src/db/schema/index.js';
import { todayKyiv } from '../../src/partners/partners.service.js';
import { closeDeps, resetDb, testDeps } from '../helpers.js';
import { harness } from '../games/fixtures.js';

const PHONE = '+380 67 123 45 67';
const deps = await testDeps();
const { db, redis } = deps;
const app = createApp(deps);
const { userWithAge, call } = harness(deps, app);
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

async function setup(live = true) {
  const owner = await person(`own${Math.random().toString(36).slice(2, 6)}`);
  const gm = await person(`gm${Math.random().toString(36).slice(2, 6)}`);
  const [p] = await db
    .insert(partners)
    .values({ name: 'Дракон', kind: 'club', city: 'Львів', ownerUserId: owner.id })
    .$returningId();
  const clubId = p!.id;
  const [s] = await db
    .insert(partnerships)
    .values({
      partnerId: clubId,
      type: 'open_events',
      status: live ? 'active' : 'draft',
      startsOn: day(-1),
    })
    .$returningId();
  await db.insert(clubGms).values({ partnerId: clubId, userId: gm.id, status: 'accepted' });
  const created = await call('post', `/api/clubs/${clubId}/events`, owner.cookie, {
    title: 'Субота настолок',
    place: 'вул. Сонячна, 5',
    startTime: '18:00',
    durationMinutes: 240,
    repeat: 'once',
    startsOn: day(3),
  });
  expect(created.status).toBe(201);
  const eventId = created.body.items[0].id as number;
  const table = await call('post', `/api/club-events/${eventId}/tables`, owner.cookie, {
    gm: gm.nickname,
    title: 'Втрачена шахта',
    seats: 1,
  });
  expect(table.status).toBe(201);
  const tableId = table.body.items[0].tables[0].id as number;
  return { owner, gm, clubId, eventId, tableId, shipId: s!.id };
}

describe('club events: owner', () => {
  it('only the club owner manages events; table GMs must be club GMs', async () => {
    const { owner, clubId, eventId } = await setup();
    const stranger = await person('stranger');
    expect((await call('get', `/api/clubs/${clubId}/events`, stranger.cookie)).status).toBe(404);
    expect(
      (await call('patch', `/api/club-events/${eventId}`, stranger.cookie, { title: 'X' })).status,
    ).toBe(404);
    const notGm = await call('post', `/api/club-events/${eventId}/tables`, owner.cookie, {
      gm: stranger.nickname,
      title: 'X',
      seats: 4,
    });
    expect(notGm.status).toBe(400);
    const list = await call('get', `/api/clubs/${clubId}/events`, owner.cookie);
    expect(list.body.live).toBe(true);
    expect(list.body.items[0]).toMatchObject({ title: 'Субота настолок', upcoming: [day(3)] });
  });

  it('weekly events show the configured dates; a skipped day disappears', async () => {
    const { owner, clubId } = await setup();
    const created = await call('post', `/api/clubs/${clubId}/events`, owner.cookie, {
      title: 'Щотижня',
      startTime: '19:00',
      durationMinutes: 180,
      repeat: 'weekly',
      weekdays: [0, 3],
      intervalWeeks: 2,
      startsOn: day(0),
    });
    const ev = created.body.items.find((e: { title: string }) => e.title === 'Щотижня');
    const expected = clubEventDates(
      { repeat: 'weekly', weekdays: [0, 3], intervalWeeks: 2, startsOn: day(0), endsOn: null },
      day(0),
      day(27),
    );
    expect(ev.upcoming).toEqual(expected);
    const skipped = await call('patch', `/api/club-events/${ev.id}`, owner.cookie, {
      skip: expected[0],
    });
    const after = skipped.body.items.find((e: { id: number }) => e.id === ev.id);
    expect(after.upcoming).toEqual(expected.slice(1));
  });
});

describe('club events: players', () => {
  it('the club sees the phone; account deletion clears it', async () => {
    const { tableId, owner, eventId } = await setup();
    const p = await person('phoneplayer');
    await call('post', `/api/club-event-tables/${tableId}/signups`, p.cookie, {
      date: day(3),
      phone: PHONE,
    });
    const seen = await call('get', `/api/club-events/${eventId}/days/${day(3)}`, owner.cookie);
    expect(seen.body.tables[0].people[0].phone).toBe(PHONE);
    expect((await call('delete', '/api/me', p.cookie)).status).toBe(204);
    const after = await call('get', `/api/club-events/${eventId}/days/${day(3)}`, owner.cookie);
    expect(JSON.stringify(after.body)).not.toContain('123 45 67');
  });

  it('public schedule and day; signing up fills seats, then the queue; cancel promotes', async () => {
    const { eventId, tableId, owner } = await setup();
    const schedule = await request(app).get('/api/events');
    expect(schedule.body.items).toEqual([
      expect.objectContaining({ eventId, date: day(3), title: 'Субота настолок' }),
    ]);
    const a = await person('playera');
    const b = await person('playerb');
    const first = await call('post', `/api/club-event-tables/${tableId}/signups`, a.cookie, {
      date: day(3),
      phone: PHONE,
    });
    expect(first.body.tables[0]).toMatchObject({ taken: 1, mine: 'signed' });
    const second = await call('post', `/api/club-event-tables/${tableId}/signups`, b.cookie, {
      date: day(3),
      phone: PHONE,
    });
    expect(second.body.tables[0]).toMatchObject({
      taken: 1,
      queued: 1,
      mine: 'queued',
      queuePosition: 1,
    });
    // Гість бачить лічильники без «мого».
    const guest = await request(app).get(`/api/events/${eventId}/${day(3)}`);
    expect(guest.body.tables[0].mine).toBeUndefined();

    await call('delete', `/api/club-event-tables/${tableId}/signups/${day(3)}`, a.cookie);
    const bView = await call('get', `/api/events/${eventId}/${day(3)}`, b.cookie);
    expect(bView.body.tables[0]).toMatchObject({ taken: 1, queued: 0, mine: 'signed' });
    const [note] = await db
      .select()
      .from(notifications)
      .where(and(eq(notifications.userId, b.id), eq(notifications.type, 'event.promoted')));
    expect(note!.payload).toMatchObject({
      gameTitle: 'Втрачена шахта',
      partnerName: 'Субота настолок',
    });

    const att = await call('get', `/api/club-events/${eventId}/days/${day(3)}`, owner.cookie);
    expect(att.body.tables[0].people).toEqual([
      expect.objectContaining({
        person: expect.objectContaining({ publicId: b.publicId }),
        status: 'signed',
        came: null,
      }),
    ]);
    const came = await call(
      'put',
      `/api/club-events/${eventId}/days/${day(3)}/came`,
      owner.cookie,
      {
        publicId: b.publicId,
        came: true,
      },
    );
    expect(came.body.tables[0].people[0].came).toBe(true);
  });

  it('wrong dates, own table and a second table the same day are refused', async () => {
    const { tableId, gm, eventId, owner } = await setup();
    const p = await person('playerc');
    expect(
      (
        await call('post', `/api/club-event-tables/${tableId}/signups`, p.cookie, {
          date: day(4),
          phone: PHONE,
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await call('post', `/api/club-event-tables/${tableId}/signups`, gm.cookie, {
          date: day(3),
          phone: PHONE,
        })
      ).status,
    ).toBe(400);
    const second = await call('post', `/api/club-event-tables/${tableId}/signups`, owner.cookie, {
      date: day(3),
      phone: PHONE,
    });
    expect(second.status).toBe(200);
    const other = await call('post', `/api/club-events/${eventId}/tables`, owner.cookie, {
      gm: gm.nickname,
      title: 'Другий стіл',
      seats: 4,
    });
    const otherId = other.body.items[0].tables[1].id as number;
    expect(
      (
        await call('post', `/api/club-event-tables/${otherId}/signups`, owner.cookie, {
          date: day(3),
          phone: PHONE,
        })
      ).status,
    ).toBe(400);
  });

  it('more seats move the queue; newcomers do not jump the queue', async () => {
    const { tableId, owner } = await setup();
    const a = await person('qa');
    const b = await person('qb');
    const c = await person('qc');
    for (const u of [a, b]) {
      await call('post', `/api/club-event-tables/${tableId}/signups`, u.cookie, {
        date: day(3),
        phone: PHONE,
      });
    }
    await call('patch', `/api/club-event-tables/${tableId}`, owner.cookie, { seats: 2 });
    const bView = await call(
      'get',
      `/api/events/${(await call('get', `/api/events`)).body.items[0].eventId}/${day(3)}`,
      b.cookie,
    );
    expect(bView.body.tables[0]).toMatchObject({ mine: 'signed', taken: 2, queued: 0 });
    const promoted = await db
      .select()
      .from(notifications)
      .where(and(eq(notifications.userId, b.id), eq(notifications.type, 'event.promoted')));
    expect(promoted).toHaveLength(1);
    await call('post', `/api/club-event-tables/${tableId}/signups`, c.cookie, {
      date: day(3),
      phone: PHONE,
    });
    // Одне місце звільнилось, але є черга? Немає — c стає в чергу, бо місць 2 і обидва зайняті.
    const cView = await call('get', `/api/events/${bView.body.eventId}/${day(3)}`, c.cookie);
    expect(cView.body.tables[0].mine).toBe('queued');
  });

  it('a skipped day or a deleted table cancels signups and tells the people', async () => {
    const { tableId, owner, eventId } = await setup();
    const a = await person('sa');
    await call('post', `/api/club-event-tables/${tableId}/signups`, a.cookie, {
      date: day(3),
      phone: PHONE,
    });
    await call('patch', `/api/club-events/${eventId}`, owner.cookie, { skip: day(3) });
    const cancelled = await db
      .select()
      .from(notifications)
      .where(and(eq(notifications.userId, a.id), eq(notifications.type, 'event.cancelled')));
    expect(cancelled).toHaveLength(1);
    expect(cancelled[0]!.payload).toMatchObject({
      gameTitle: 'Втрачена шахта',
      partnerName: 'Субота настолок',
    });
    expect((await call('get', `/api/events/${eventId}/${day(3)}`, a.cookie)).status).toBe(404);

    await call('patch', `/api/club-events/${eventId}`, owner.cookie, { unskip: day(3) });
    const b = await person('sb');
    await call('post', `/api/club-event-tables/${tableId}/signups`, b.cookie, {
      date: day(3),
      phone: PHONE,
    });
    await call('delete', `/api/club-event-tables/${tableId}`, owner.cookie);
    const toB = await db
      .select()
      .from(notifications)
      .where(and(eq(notifications.userId, b.id), eq(notifications.type, 'event.cancelled')));
    expect(toB).toHaveLength(1);
  });

  it('without a live partnership the club events are hidden', async () => {
    const { eventId, shipId } = await setup();
    await db.update(partnerships).set({ status: 'ended' }).where(eq(partnerships.id, shipId));
    expect((await request(app).get('/api/events')).body.items).toEqual([]);
    expect((await request(app).get(`/api/events/${eventId}/${day(3)}`)).status).toBe(404);
  });
});
