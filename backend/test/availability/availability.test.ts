import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/app.js';
import { eq } from 'drizzle-orm';
import { createSession } from '../../src/auth/session.service.js';
import {
  availabilityBusySlots,
  availabilityDays,
  availabilitySlots,
  users,
} from '../../src/db/schema/index.js';
import { purgePastAvailabilityDays } from '../../src/availability/availability.service.js';
import { closeDeps, createUser, resetDb, testDeps } from '../helpers.js';

const deps = await testDeps();
const { db, redis } = deps;
const app = createApp(deps);

beforeEach(async () => {
  await redis.flushdb();
  await resetDb(db);
});
afterAll(async () => {
  await redis.flushdb();
  await closeDeps(deps);
});

async function login(userId: number): Promise<string> {
  const { token } = await createSession(deps, userId, {});
  return `nri_sid=${token}; nri_csrf=t`;
}
const call = (method: 'get' | 'put', path: string, cookie: string, body?: object) =>
  request(app)[method](path).set('Cookie', cookie).set('X-CSRF-Token', 't').send(body);

describe('availability', () => {
  it('GET returns empty calendar with users.timezone', async () => {
    const u = await createUser(db, { nickname: 'A', timezone: 'Europe/Warsaw' });
    const res = await call('get', '/api/me/availability', await login(u.id));
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      timezone: 'Europe/Warsaw',
      slots: [],
      busySlots: [],
      busyDates: [],
      days: [],
      imported: false,
    });
  });

  it('PUT with overlapping slots is 400 VALIDATION', async () => {
    const u = await createUser(db, { nickname: 'A' });
    const res = await call('put', '/api/me/availability', await login(u.id), {
      timezone: 'Europe/Kyiv',
      slots: [
        { weekday: 0, startMin: 600, endMin: 720 },
        { weekday: 0, startMin: 660, endMin: 780 },
      ],
      busyDates: [],
      days: [],
    });
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toContain('VALIDATION');
  });

  it('PUT replaces previous slots and normalizes; timezone is the account one', async () => {
    const u = await createUser(db, { nickname: 'A', timezone: 'Europe/Kyiv' });
    const cookie = await login(u.id);
    await call('put', '/api/me/availability', cookie, {
      timezone: 'Europe/Kyiv',
      slots: [{ weekday: 1, startMin: 0, endMin: 60 }],
      busyDates: ['2030-01-01'],
    });
    const res = await call('put', '/api/me/availability', cookie, {
      timezone: 'America/New_York',
      slots: [
        { weekday: 3, startMin: 720, endMin: 780 },
        { weekday: 3, startMin: 600, endMin: 720 },
      ],
      busyDates: ['2030-02-02', '2030-02-02'],
    });
    expect(res.status).toBe(200);
    const expected = {
      timezone: 'Europe/Kyiv',
      slots: [{ weekday: 3, startMin: 600, endMin: 780 }],
      busySlots: [],
      busyDates: ['2030-02-02'],
      days: [],
      imported: false,
    };
    expect(res.body).toEqual(expected);
    expect((await call('get', '/api/me/availability', cookie)).body).toEqual(expected);
  });

  it('busy slots: saved, replaced, cleared; overlapping the free ones is 400', async () => {
    const u = await createUser(db, { nickname: 'A' });
    const cookie = await login(u.id);
    const at = (startMin: number, endMin: number, weekday = 1) => ({ weekday, startMin, endMin });
    const put = (body: object) =>
      call('put', '/api/me/availability', cookie, { slots: [], busyDates: [], ...body });
    const first = await put({ slots: [at(1080, 1320)], busySlots: [at(600, 660), at(540, 600)] });
    expect(first.body).toMatchObject({ slots: [at(1080, 1320)], busySlots: [at(540, 660)] });
    expect((await put({ slots: [at(600, 720)], busySlots: [at(660, 780)] })).status).toBe(400);
    expect((await call('get', '/api/me/availability', cookie)).body.busySlots).toEqual([
      at(540, 660),
    ]);
    // Старий клієнт: поля немає — зайняте лишається, накрите вільним обрізано.
    const old = await put({ slots: [at(600, 630)] });
    expect(old.body.busySlots).toEqual([at(540, 600), at(630, 660)]);
    expect((await put({})).body.busySlots).toEqual([at(540, 600), at(630, 660)]);
    expect((await put({ busySlots: [at(0, 60, 6)] })).body.busySlots).toEqual([at(0, 60, 6)]);
    expect((await put({ busySlots: [] })).body.busySlots).toEqual([]);
  });

  it('rows overlapping after an old server saved read as free', async () => {
    const u = await createUser(db, { nickname: 'A' });
    await db
      .insert(availabilitySlots)
      .values({ userId: u.id, weekday: 1, startMin: 600, endMin: 660 });
    await db
      .insert(availabilityBusySlots)
      .values({ userId: u.id, weekday: 1, startMin: 540, endMin: 720 });
    const { body } = await call('get', '/api/me/availability', await login(u.id));
    expect(body.busySlots).toEqual([
      { weekday: 1, startMin: 540, endMin: 600 },
      { weekday: 1, startMin: 660, endMin: 720 },
    ]);
  });

  it('concurrent saves do not mix or fail', async () => {
    const u = await createUser(db, { nickname: 'A' });
    const cookie = await login(u.id);
    const set = (k: number) => ({
      slots: [0, 1, 2].map((weekday) => ({ weekday, startMin: k * 60, endMin: k * 60 + 30 })),
      busySlots: [0, 1, 2].map((weekday) => ({
        weekday,
        startMin: k * 60 + 30,
        endMin: k * 60 + 60,
      })),
      busyDates: [],
    });
    const res = await Promise.all(
      [1, 2, 3, 4, 5].map((k) => call('put', '/api/me/availability', cookie, set(k))),
    );
    expect(res.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    const { body } = await call('get', '/api/me/availability', cookie);
    const k = body.slots[0].startMin / 60;
    expect(body).toMatchObject({ slots: set(k).slots, busySlots: set(k).busySlots });
  });

  it('PUT never changes users.timezone (R5: the account zone drives the calendar)', async () => {
    const u = await createUser(db, { nickname: 'A', timezone: 'Europe/Warsaw' });
    const cookie = await login(u.id);
    for (const body of [
      { timezone: 'Asia/Tokyo', slots: [], busyDates: [] },
      { slots: [{ weekday: 2, startMin: 1140, endMin: 1380 }], busyDates: [] },
    ]) {
      const res = await call('put', '/api/me/availability', cookie, body);
      expect(res.status).toBe(200);
      expect(res.body.timezone).toBe('Europe/Warsaw');
    }
    const [row] = await db.select().from(users).where(eq(users.id, u.id));
    expect(row!.timezone).toBe('Europe/Warsaw');
  });

  it("another user's calendar is not reachable", async () => {
    const a = await createUser(db, { nickname: 'A' });
    const b = await createUser(db, { nickname: 'B' });
    await call('put', '/api/me/availability', await login(a.id), {
      timezone: 'Europe/Kyiv',
      slots: [{ weekday: 0, startMin: 0, endMin: 30 }],
      busyDates: [],
    });
    expect((await call('get', '/api/me/availability', await login(b.id))).body.slots).toEqual([]);
    expect((await request(app).get(`/api/users/${a.publicId}/availability`)).status).toBe(404);
    expect((await request(app).get('/api/me/availability')).status).toBe(401);
  });
});

describe('special days (weeks ahead)', () => {
  const iso = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

  it('saved and read back; past ones dropped; a client without `days` keeps them', async () => {
    const u = await createUser(db, { nickname: 'A', timezone: 'UTC' });
    const cookie = await login(u.id);
    const put = await call('put', '/api/me/availability', cookie, {
      slots: [],
      busyDates: [],
      days: [
        { date: iso(20), slots: [{ startMin: 1080, endMin: 1320 }], busySlots: [] },
        { date: iso(-10), slots: [], busySlots: [] },
        { date: iso(3), slots: [], busySlots: [{ startMin: 0, endMin: 1440 }] },
      ],
    });
    expect(put.status).toBe(200);
    expect(put.body.days).toEqual([
      { date: iso(3), slots: [], busySlots: [{ startMin: 0, endMin: 1440 }] },
      { date: iso(20), slots: [{ startMin: 1080, endMin: 1320 }], busySlots: [] },
    ]);
    const old = await call('put', '/api/me/availability', cookie, { slots: [], busyDates: [] });
    expect(old.body.days).toHaveLength(2);
    const cleared = await call('put', '/api/me/availability', cookie, {
      slots: [],
      busyDates: [],
      days: [],
    });
    expect(cleared.body.days).toEqual([]);
  });

  it('too far ahead is 400; the daily job removes past days', async () => {
    const u = await createUser(db, { nickname: 'A', timezone: 'UTC' });
    const cookie = await login(u.id);
    const far = await call('put', '/api/me/availability', cookie, {
      slots: [],
      busyDates: [],
      days: [{ date: iso(120), slots: [], busySlots: [] }],
    });
    expect(far.status).toBe(400);
    expect(far.body.error.details).toEqual({ reason: 'AVAILABILITY_DAY_RANGE' });
    await db.insert(availabilityDays).values([
      { userId: u.id, date: iso(-5), slots: [], busySlots: [] },
      { userId: u.id, date: iso(5), slots: [], busySlots: [] },
    ]);
    expect(await purgePastAvailabilityDays(deps)).toBe(1);
    expect((await db.select().from(availabilityDays)).map((d) => d.date)).toEqual([iso(5)]);
  });
});
