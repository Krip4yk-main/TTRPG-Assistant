import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { TIME_POLL_ANSWERS_MAX, localDate } from '@nri/shared';
import { createApp } from '../../src/app.js';
import { timePollAnswers, timePolls } from '../../src/db/schema/index.js';
import { purgeTimePolls } from '../../src/time-polls/time-polls.js';
import { closeDeps, resetDb, testDeps } from '../helpers.js';
import { harness } from '../games/fixtures.js';

const deps = await testDeps();
const { db, redis } = deps;
const app = createApp(deps);
const { call } = harness(deps, app);

beforeEach(async () => {
  await redis.flushdb();
  await resetDb(db);
});
afterAll(async () => {
  await redis.flushdb();
  await closeDeps(deps);
});

const today = () => localDate(new Date(), 'Europe/Kyiv');
const shift = (iso: string, days: number) =>
  new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const poll = (patch: object = {}) => ({
  title: 'Срібна гавань',
  timezone: 'Europe/Kyiv',
  startDate: today(),
  days: 7,
  fromHour: 16,
  toHour: 22,
  ...patch,
});
const create = async (patch: object = {}) => {
  const res = await call('post', '/api/time-polls', undefined, poll(patch));
  expect(res.status).toBe(201);
  return res.body as { token: string; adminKey: string };
};
const get = (token: string) => call('get', `/api/time-polls/${token}`);
const answer = (token: string, body: object) =>
  call('post', `/api/time-polls/${token}/answers`, undefined, body);

describe('time polls without an account', () => {
  it('create, answer, edit and delete with own keys only', async () => {
    const { token, adminKey } = await create();
    expect(token).toMatch(/^[A-Za-z0-9_-]{16}$/);
    const [row] = await db.select().from(timePolls);
    expect(row!.adminHash).not.toContain(adminKey);
    const a = await answer(token, { name: 'Марта', cells: [3, 1, 1, 40] });
    expect(a.status).toBe(201);
    const b = await answer(token, { name: 'Ігор', cells: [1] });
    const view = await get(token);
    expect(view.headers['cache-control']).toBe('no-store');
    expect(view.body).toMatchObject({ title: 'Срібна гавань', days: 7, fromHour: 16, toHour: 22 });
    expect(view.body.answers).toEqual([
      { id: a.body.id, name: 'Марта', cells: [1, 3, 40] },
      { id: b.body.id, name: 'Ігор', cells: [1] },
    ]);
    expect(JSON.stringify(view.body)).not.toMatch(/Hash|key/i);
    const put = (id: number, key: string) =>
      call('put', `/api/time-polls/${token}/answers/${id}`, undefined, {
        name: 'Марта',
        cells: [2],
        key,
      });
    expect((await put(a.body.id, b.body.key)).status).toBe(403);
    expect((await put(a.body.id, a.body.key)).status).toBe(204);
    const del = (id: number, key: string) =>
      call('delete', `/api/time-polls/${token}/answers/${id}`, undefined, { key });
    expect((await del(b.body.id, a.body.key)).status).toBe(403);
    expect((await del(b.body.id, adminKey)).status).toBe(204);
    expect((await get(token)).body.answers).toEqual([{ id: a.body.id, name: 'Марта', cells: [2] }]);
    const drop = (key: string) => call('delete', `/api/time-polls/${token}`, undefined, { key });
    expect((await drop(a.body.key)).status).toBe(403);
    expect((await drop(adminKey)).status).toBe(204);
    expect((await get(token)).status).toBe(404);
    expect(await db.select().from(timePollAnswers)).toEqual([]);
  });

  it('dates, hours, cells, names and titles are checked', async () => {
    const bad = (patch: object) => call('post', '/api/time-polls', undefined, poll(patch));
    expect((await bad({ startDate: shift(today(), -1) })).status).toBe(400);
    expect((await bad({ startDate: shift(today(), 61) })).status).toBe(400);
    expect((await bad({ days: 29 })).status).toBe(400);
    expect((await bad({ fromHour: 20, toHour: 20 })).status).toBe(400);
    expect((await bad({ timezone: 'Europe/Moscow' })).status).toBe(400);
    expect((await bad({ title: 'Почему только сейчас' })).status).toBe(422);
    const { token } = await create({ days: 1, fromHour: 18, toHour: 20 });
    expect((await answer(token, { name: 'Ю', cells: [2] })).status).toBe(400);
    expect((await answer(token, { name: 'х'.repeat(33), cells: [] })).status).toBe(400);
    expect((await answer(token, { name: 'Сейчас_Hero', cells: [] })).status).toBe(422);
    expect((await get('short')).status).toBe(404);
  });

  it('thirty answers at most', async () => {
    const { token } = await create();
    await db.insert(timePollAnswers).values(
      Array.from({ length: TIME_POLL_ANSWERS_MAX }, (_, i) => ({
        pollId: 1,
        name: `Гравець ${i}`,
        cells: [],
        editHash: 'x'.repeat(64),
      })),
    );
    const res = await answer(token, { name: 'Зайвий', cells: [] });
    expect([res.status, res.body.error.code]).toEqual([409, 'TIME_POLL_FULL']);
  });

  it('expires thirty days after the last day', async () => {
    const { token } = await create({ days: 1 });
    const [row] = await db.select().from(timePolls);
    const late = new Date(row!.expiresAt.getTime() + 1000);
    expect(row!.expiresAt.getTime() - Date.now()).toBeGreaterThan(30 * 86_400_000);
    expect(row!.expiresAt.getTime() - Date.now()).toBeLessThan(32 * 86_400_000);
    expect(await purgeTimePolls(deps, new Date())).toBe(0);
    expect(await purgeTimePolls(deps, late)).toBe(1);
    expect((await get(token)).status).toBe(404);
    expect(await db.select().from(timePolls).where(eq(timePolls.token, token))).toEqual([]);
  });

  it('ten polls an hour from one address', async () => {
    for (let i = 0; i < 10; i++) await create();
    expect((await call('post', '/api/time-polls', undefined, poll())).status).toBe(429);
  });
});
