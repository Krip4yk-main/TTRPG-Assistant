import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/app.js';
import { eq } from 'drizzle-orm';
import { createSession } from '../../src/auth/session.service.js';
import { availabilityBusySlots, availabilitySlots, users } from '../../src/db/schema/index.js';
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
