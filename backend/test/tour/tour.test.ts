import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { newTour, TOUR_POSTPONE_MS, type TourDto, type TourState } from '@nri/shared';
import { createApp } from '../../src/app.js';
import { resolveLogin } from '../../src/auth/identity.service.js';
import { authIdentities, users } from '../../src/db/schema/index.js';
import { restoreAccount } from '../../src/users/restore.service.js';
import {
  banUser,
  completeProfile,
  deleteAccount,
  eraseAccount,
  eraseDeletedAccount,
} from '../../src/users/users.service.js';
import { changeTour } from '../../src/tour/tour.service.js';
import { closeDeps, createUser, DEADLOCK, failingDb, resetDb, testDeps } from '../helpers.js';
import { harness } from '../games/fixtures.js';

const deps = await testDeps();
const { db, redis } = deps;
const app = createApp(deps);
const { call, login } = harness(deps, app);

beforeEach(async () => {
  await redis.flushdb();
  await resetDb(db);
});
afterAll(async () => {
  await redis.flushdb();
  await closeDeps(deps);
});

const row = async (id: number) => (await db.select().from(users).where(eq(users.id, id)))[0]!;
async function get(cookie: string): Promise<TourDto> {
  const res = await call('get', '/api/me/tour', cookie);
  expect(res.status).toBe(200);
  return res.body as TourDto;
}
async function act(cookie: string, action: object): Promise<TourDto> {
  const res = await call('post', '/api/me/tour', cookie, { action });
  expect(res.status).toBe(200);
  return res.body as TourDto;
}
const see = (key: string) => ({ type: 'see', key });

async function newcomer(tour: unknown = newTour()) {
  const u = await createUser(db, { nickname: 'Hero', tour: tour as TourState });
  return { id: u.id, cookie: await login(u.id) };
}

describe('tour state of an account', () => {
  it('completing the profile makes the tour due', async () => {
    const { userId } = await resolveLogin(deps, {
      provider: 'google',
      subject: 'g',
      displayName: 'G',
    });
    expect((await row(userId)).tour).toBeNull();
    const cookie = await login(userId);
    const early = await call('get', '/api/me/tour', cookie);
    expect(early.status).toBe(403);
    expect(early.body.error.code).toBe('PROFILE_INCOMPLETE');
    await completeProfile(deps, userId, { nickname: 'Hero', birthDate: '1990-01-01' });
    expect((await row(userId)).tour).toEqual(newTour());
    expect(await get(await login(userId))).toMatchObject({
      due: true,
      steps: ['welcome'],
      step: 'welcome',
      serverNow: expect.any(String),
    });
  });

  it('existing users (NULL) see nothing by themselves; reset works', async () => {
    const u = await newcomer(null);
    expect(await get(u.cookie)).toMatchObject({
      state: null,
      steps: [],
      due: false,
      hasNew: false,
      roleTraining: [],
      roleOffer: null,
    });
    await act(u.cookie, { type: 'start', role: 'player' });
    await act(u.cookie, see('search'));
    expect((await row(u.id)).tour).toBeNull();
    expect(await act(u.cookie, { type: 'reset' })).toMatchObject({ due: true, steps: ['welcome'] });
    expect((await row(u.id)).tour).toEqual(newTour());
  });

  it('a corrupted value is the same as NULL', async () => {
    const u = await newcomer({ status: 'weird', seen: 5 });
    expect(await get(u.cookie)).toMatchObject({ state: null, due: false, steps: [] });
    expect(await act(u.cookie, { type: 'postpone' })).toMatchObject({ state: null });
    expect(await act(u.cookie, { type: 'reset' })).toMatchObject({ due: true });
  });

  it('removed steps in the stored state are ignored', async () => {
    const u = await newcomer({ ...newTour(), status: 'done', role: 'gm', seen: { gone: 1 } });
    expect((await get(u.cookie)).state!.seen).toEqual({});
  });
});

describe('POST /api/me/tour', () => {
  it('keeps the progress on the account', async () => {
    const u = await newcomer();
    await act(u.cookie, see('welcome'));
    await act(u.cookie, { type: 'start', role: 'player' });
    const s = await act(u.cookie, see('gameCard'));
    expect(s).toMatchObject({ step: 'gameCard', due: false, state: { seen: { gameCard: 1 } } });
    expect(await get(await login(u.id))).toEqual({ ...s, serverNow: expect.any(String) });
  });

  it('a postpone lasts 24 h of the server', async () => {
    // Нерухомий годинник (після тесту його відновлює test/setup/clock.ts).
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
    const u = await newcomer();
    await act(u.cookie, { type: 'start', role: 'gm' });
    await act(u.cookie, see('createGame'));
    const p = await act(u.cookie, { type: 'postpone' });
    const until = Date.parse(p.state!.postponedUntil!);
    expect(until - Date.parse(p.serverNow)).toBe(TOUR_POSTPONE_MS);
    vi.setSystemTime(until - 1);
    expect((await get(u.cookie)).due).toBe(false);
    vi.setSystemTime(until);
    expect(await get(u.cookie)).toMatchObject({ due: true, step: 'createGame' });
  });

  it('a deadlock is retried', async () => {
    const u = await newcomer();
    const once = { db: failingDb(db, DEADLOCK, 1) };
    expect((await changeTour(once, u.id, { type: 'decline' })).state!.status).toBe('declined');
  });

  it('parallel tabs lose no step', async () => {
    const u = await newcomer();
    await act(u.cookie, { type: 'start', role: 'both' });
    const keys = ['search', 'gameCard', 'myGames', 'calendar', 'viewSwitch', 'createGame'];
    await Promise.all(keys.map((k) => act(u.cookie, see(k))));
    const s = await get(u.cookie);
    expect(Object.keys(s.state!.seen).sort()).toEqual([...keys].sort());
    expect(s.step).toBe('createGame');
  });

  it('unknown keys change nothing, a wrong action is 400', async () => {
    const u = await newcomer();
    await act(u.cookie, see('nope'));
    await act(u.cookie, see('__proto__'));
    expect((await row(u.id)).tour).toEqual(newTour());
    for (const body of [{}, { action: { type: 'x' } }, { action: { type: 'start' } }]) {
      expect((await call('post', '/api/me/tour', u.cookie, body)).status).toBe(400);
    }
  });

  it('needs a session, CSRF and an unbanned account', async () => {
    expect((await request(app).get('/api/me/tour')).status).toBe(401);
    const u = await newcomer();
    const noCsrf = await request(app)
      .post('/api/me/tour')
      .set('Cookie', u.cookie)
      .send({ action: { type: 'decline' } });
    expect(noCsrf.status).toBe(403);
    expect((await row(u.id)).tour).toEqual(newTour());
    await banUser(deps, u.id);
    expect((await call('get', '/api/me/tour', u.cookie)).status).toBe(403);
  });

  it('is not shown in /api/me or the public profile', async () => {
    const u = await newcomer();
    expect((await call('get', '/api/me', u.cookie)).body).not.toHaveProperty('tour');
    const { publicId } = await row(u.id);
    const pub = await call('get', `/api/users/${publicId}`, u.cookie);
    expect(pub.status).toBe(200);
    expect(JSON.stringify(pub.body)).not.toContain('offeredOtherRole');
  });
});

describe('deleted accounts', () => {
  async function deleted() {
    const u = await newcomer();
    await db.insert(authIdentities).values({ userId: u.id, provider: 'google', subject: 'g' });
    await act(u.cookie, { type: 'start', role: 'player' });
    await act(u.cookie, see('search'));
    const { tour } = await row(u.id);
    await deleteAccount(deps, u.id);
    const deletedAt = (await row(u.id)).deletedAt!.getTime();
    return { ...u, tour, access: { userId: u.id, deletedAt, consume: async () => true } };
  }

  it('soft delete and restore keep the state', async () => {
    const u = await deleted();
    expect(u.tour).not.toBeNull();
    expect((await row(u.id)).tour).toEqual(u.tour);
    await restoreAccount(deps, u.access);
    expect((await row(u.id)).tour).toEqual(u.tour);
    expect(await get(await login(u.id))).toMatchObject({ step: 'search', due: false });
  });

  it('erase clears it, right away or later', async () => {
    const later = await deleted();
    await eraseDeletedAccount(deps, later.access);
    expect((await row(later.id)).tour).toBeNull();
    const now = await newcomer();
    await eraseAccount(deps, now.id);
    expect((await row(now.id)).tour).toBeNull();
  });
});
