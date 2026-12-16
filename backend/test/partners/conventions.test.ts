import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { createApp } from '../../src/app.js';
import {
  conventionSignups,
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

async function person(nick: string) {
  const u = await userWithAge(30, nick);
  const [row] = await db.select().from(users).where(eq(users.id, u.id));
  return { ...u, nickname: row!.nickname! };
}

async function organizer(ownerId: number, live = true) {
  const [p] = await db
    .insert(partners)
    .values({ name: 'Гільдія', kind: 'event', city: 'Київ', ownerUserId: ownerId })
    .$returningId();
  await db.insert(partnerships).values({
    partnerId: p!.id,
    type: 'convention',
    status: live ? 'active' : 'draft',
    startsOn: day(-1),
  });
  return p!.id;
}

/** Конвент на 2 дні від завтра з одним залом. */
async function setup(maxSignups: number | null = null) {
  const owner = await person('corg');
  const pid = await organizer(owner.id);
  const created = await call('post', `/api/clubs/${pid}/conventions`, owner.cookie, {
    title: 'КиївКон',
    startsOn: day(1),
    endsOn: day(2),
    city: 'Київ',
    maxSignups,
  });
  expect(created.status).toBe(200);
  const cid = created.body.id as number;
  const room = await call('post', `/api/conventions/${cid}/rooms`, owner.cookie, { name: 'Зал А' });
  const roomId = room.body.rooms[0].id as number;
  const slot = async (startTime: string, endTime: string, seats = 1, d = day(1)) => {
    const r = await call('post', `/api/conventions/${cid}/slots`, owner.cookie, {
      roomId,
      day: d,
      startTime,
      endTime,
      title: `Гра ${startTime}`,
      seats,
    });
    expect(r.status).toBe(200);
    return Math.max(...r.body.slots.map((s: { id: number }) => s.id));
  };
  return { owner, pid, cid, roomId, slot };
}

describe('conventions', () => {
  it('organizer only; dates within 7 days, not past; not live — refused and hidden', async () => {
    const owner = await person('corg1');
    const other = await person('cother');
    const pid = await organizer(owner.id);
    const post = (who: { cookie: string }, body: object) =>
      call('post', `/api/clubs/${pid}/conventions`, who.cookie, { title: 'Кон', ...body });
    expect((await post(other, { startsOn: day(1), endsOn: day(1) })).status).toBe(404);
    expect((await post(owner, { startsOn: day(-1), endsOn: day(1) })).status).toBe(400);
    expect((await post(owner, { startsOn: day(1), endsOn: day(8) })).status).toBe(400);
    const ok = await post(owner, { startsOn: day(1), endsOn: day(7) });
    expect(ok.status).toBe(200);
    expect(ok.body.manage).toBe(true);
    const dead = await organizer(owner.id, false);
    expect(
      (
        await call('post', `/api/clubs/${dead}/conventions`, owner.cookie, {
          title: 'Ні',
          startsOn: day(1),
          endsOn: day(1),
        })
      ).status,
    ).toBe(400);
    await db.update(partnerships).set({ status: 'paused' }).where(eq(partnerships.partnerId, pid));
    expect((await call('get', `/api/conventions/${ok.body.id}`, other.cookie)).status).toBe(404);
    expect((await call('get', `/api/conventions/${ok.body.id}`, owner.cookie)).status).toBe(200);
  });

  it('slots: day in range, end after start; signup, queue, overlap and promotion', async () => {
    const { owner, cid, roomId, slot } = await setup();
    const bad = await call('post', `/api/conventions/${cid}/slots`, owner.cookie, {
      roomId,
      day: day(5),
      startTime: '10:00',
      endTime: '12:00',
      title: 'X',
      seats: 2,
    });
    expect(bad.status).toBe(400);
    const a = await slot('10:00', '12:00', 1);
    const b = await slot('11:00', '13:00', 1);
    const c = await slot('12:00', '14:00', 1);
    const p1 = await person('cp1');
    const p2 = await person('cp2');
    const s1 = await call('post', `/api/convention-slots/${a}/signups`, p1.cookie);
    expect(s1.body.slots.find((s: { id: number }) => s.id === a).mine).toEqual({
      status: 'signed',
    });
    // 11:00–13:00 перетинається з 10:00–12:00; 12:00–14:00 — ні (стик).
    expect((await call('post', `/api/convention-slots/${b}/signups`, p1.cookie)).status).toBe(400);
    expect((await call('post', `/api/convention-slots/${c}/signups`, p1.cookie)).status).toBe(200);
    const q = await call('post', `/api/convention-slots/${a}/signups`, p2.cookie);
    expect(q.body.slots.find((s: { id: number }) => s.id === a).mine).toEqual({
      status: 'queued',
      position: 1,
    });
    await call('delete', `/api/convention-slots/${a}/signups`, p1.cookie);
    const view = await call('get', `/api/conventions/${cid}`, p2.cookie);
    expect(view.body.slots.find((s: { id: number }) => s.id === a).mine).toEqual({
      status: 'signed',
    });
    const [n] = await db.select().from(notifications).where(eq(notifications.userId, p2.id));
    expect(n).toMatchObject({ type: 'convention.promoted' });
    expect(n!.payload).toMatchObject({ conventionId: cid, gameTitle: 'Гра 10:00' });
  });

  it('limit per person, own GM slot, deadline; seats increase promotes; delete notifies', async () => {
    const { owner, cid, roomId, slot } = await setup(1);
    const gm = await person('cgm');
    const gmSlot = await call('post', `/api/conventions/${cid}/slots`, owner.cookie, {
      roomId,
      day: day(2),
      startTime: '10:00',
      endTime: '11:00',
      title: 'Майстрова',
      gm: gm.nickname,
      seats: 3,
    });
    const gmSlotId = gmSlot.body.slots[0].id as number;
    expect(gmSlot.body.slots[0].gm.nickname).toBe(gm.nickname);
    expect(
      (await call('post', `/api/convention-slots/${gmSlotId}/signups`, gm.cookie)).status,
    ).toBe(400);
    const a = await slot('10:00', '11:00', 1);
    const b = await slot('15:00', '16:00', 1);
    const p1 = await person('cl1');
    const p2 = await person('cl2');
    await call('post', `/api/convention-slots/${a}/signups`, p1.cookie);
    expect((await call('post', `/api/convention-slots/${b}/signups`, p1.cookie)).status).toBe(400);
    await call('post', `/api/convention-slots/${a}/signups`, p2.cookie);
    expect(
      (
        await call('patch', `/api/convention-slots/${a}`, owner.cookie, { seats: 2 })
      ).body.slots.find((s: { id: number }) => s.id === a).taken,
    ).toBe(2);
    expect(
      (await call('patch', `/api/convention-slots/${a}`, owner.cookie, { seats: 1 })).status,
    ).toBe(400);
    await call('delete', `/api/convention-slots/${a}`, owner.cookie);
    const notes = await db
      .select()
      .from(notifications)
      .where(eq(notifications.type, 'convention.cancelled'));
    expect(notes.map((x) => x.userId).sort()).toEqual([p1.id, p2.id].sort());

    await call('patch', `/api/conventions/${cid}`, owner.cookie, {
      signupUntil: new Date(Date.now() - 60_000).toISOString(),
    });
    expect((await call('post', `/api/convention-slots/${b}/signups`, p1.cookie)).status).toBe(400);
  });

  it('parallel signups for the last seat: exactly one signed, the rest queued', async () => {
    const { slot } = await setup();
    const a = await slot('10:00', '12:00', 1);
    const people = await Promise.all([1, 2, 3, 4].map((i) => person(`crace${i}`)));
    await Promise.all(
      people.map((p) => call('post', `/api/convention-slots/${a}/signups`, p.cookie)),
    );
    const rows = await db.select().from(conventionSignups);
    expect(rows.filter((r) => r.status === 'signed')).toHaveLength(1);
    expect(rows.filter((r) => r.status === 'queued')).toHaveLength(3);
  });

  it('a convention cannot outlast the partnership; a room with slots stays', async () => {
    const owner = await person('cend');
    const pid = await organizer(owner.id);
    await db
      .update(partnerships)
      .set({ endsOn: day(2) })
      .where(eq(partnerships.partnerId, pid));
    const long = await call('post', `/api/clubs/${pid}/conventions`, owner.cookie, {
      title: 'Довгий',
      startsOn: day(1),
      endsOn: day(3),
    });
    expect(long.status).toBe(400);
    const { owner: o2, roomId, slot } = await setup();
    await slot('10:00', '11:00');
    expect((await call('delete', `/api/convention-rooms/${roomId}`, o2.cookie)).status).toBe(400);
  });

  it('sheets list players per slot for the organizer only; poster shows the convention', async () => {
    const { owner, cid, slot } = await setup();
    const a = await slot('10:00', '12:00', 2);
    const p1 = await person('csheet');
    await call('post', `/api/convention-slots/${a}/signups`, p1.cookie);
    const sheets = await call('get', `/api/conventions/${cid}/sheets?day=${day(1)}`, owner.cookie);
    expect(sheets.status).toBe(200);
    expect(sheets.body.slots[0]).toMatchObject({
      room: 'Зал А',
      players: [{ nickname: p1.nickname }],
    });
    expect(
      (await call('get', `/api/conventions/${cid}/sheets?day=${day(1)}`, p1.cookie)).status,
    ).toBe(404);
    const poster = await call('get', '/api/poster');
    expect(poster.body.items).toContainEqual(
      expect.objectContaining({ kind: 'convention', id: cid, date: day(1), endsOn: day(2) }),
    );
  });
});
