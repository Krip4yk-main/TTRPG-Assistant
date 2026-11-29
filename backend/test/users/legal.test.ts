import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { LEGAL_DOCS } from '@nri/shared';
import { createApp } from '../../src/app.js';
import { resolveLogin } from '../../src/auth/identity.service.js';
import { events, legalAcceptances, users } from '../../src/db/schema/index.js';
import { deleteAccount, eraseAccount } from '../../src/users/users.service.js';
import { closeDeps, createUser, resetDb, testDeps } from '../helpers.js';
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

const { terms, privacy, limits } = LEGAL_DOCS;
const PROFILE = { nickname: 'Hero', birthDate: '1990-01-01' };
const rows = (userId: number) =>
  db.select().from(legalAcceptances).where(eq(legalAcceptances.userId, userId));
const docs = async (userId: number) =>
  (await rows(userId)).map((r) => `${r.doc}@${r.version}`).sort();
const accept = (userId: number, doc: 'terms' | 'privacy' | 'limits', version: string) =>
  db.insert(legalAcceptances).values({ userId, doc, version });

async function newcomer() {
  const { userId } = await resolveLogin(deps, { provider: 'google', subject: 'g' });
  return { userId, cookie: await login(userId) };
}
async function hero() {
  const u = await createUser(db, PROFILE);
  return { userId: u.id, cookie: await login(u.id) };
}
const me = async (cookie: string) => (await call('get', '/api/me', cookie)).body;

describe('acceptance at registration', () => {
  it('records the versions the person saw; nothing stays pending; the event tells so', async () => {
    const { userId, cookie } = await newcomer();
    expect((await me(cookie)).legalPending).toEqual(['terms', 'privacy']);
    const res = await call('post', '/api/me/complete-profile', cookie, {
      ...PROFILE,
      acceptedLegal: { terms, privacy },
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ legalPending: [], limitsConsent: false });
    expect(await docs(userId)).toEqual([`privacy@${privacy}`, `terms@${terms}`]);
    const [ev] = await db.select().from(events).where(eq(events.type, 'user.activated'));
    expect(ev!.payload).toEqual({ legalAccepted: ['terms', 'privacy'] });
  });

  it('the old site (no field) still registers; the banner asks later', async () => {
    const { userId, cookie } = await newcomer();
    const res = await call('post', '/api/me/complete-profile', cookie, PROFILE);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'active', legalPending: ['terms', 'privacy'] });
    expect(await rows(userId)).toEqual([]);
    const [ev] = await db.select().from(events).where(eq(events.type, 'user.activated'));
    expect(ev!.payload).toEqual({ legalAccepted: [] });
  });

  it('an outdated version is not an acceptance; a malformed field is refused', async () => {
    const { userId, cookie } = await newcomer();
    const bad = await call('post', '/api/me/complete-profile', cookie, {
      ...PROFILE,
      acceptedLegal: { terms: true },
    });
    expect(bad.status).toBe(400);
    const res = await call('post', '/api/me/complete-profile', cookie, {
      ...PROFILE,
      acceptedLegal: { terms: '2020-01-01', privacy },
    });
    expect(res.status).toBe(200);
    expect(res.body.legalPending).toEqual(['terms']);
    expect(await docs(userId)).toEqual([`privacy@${privacy}`]);
  });

  it('a rejected registration (nickname taken) leaves no acceptance', async () => {
    await createUser(db, { nickname: 'Hero' });
    const { userId, cookie } = await newcomer();
    const res = await call('post', '/api/me/complete-profile', cookie, {
      ...PROFILE,
      acceptedLegal: { terms, privacy },
    });
    expect(res.status).toBe(409);
    expect(await rows(userId)).toEqual([]);
  });
});

describe('POST /api/me/legal', () => {
  it('an existing user accepts each document; a repeat keeps the first date', async () => {
    const { userId, cookie } = await hero();
    expect((await me(cookie)).legalPending).toEqual(['terms', 'privacy']);
    const one = await call('post', '/api/me/legal', cookie, { doc: 'terms', version: terms });
    expect(one.status).toBe(200);
    expect(one.body.legalPending).toEqual(['privacy']);
    const [first] = await rows(userId);
    await db
      .update(legalAcceptances)
      .set({ acceptedAt: new Date('2026-01-01T00:00:00Z') })
      .where(eq(legalAcceptances.userId, userId));
    await call('post', '/api/me/legal', cookie, { doc: 'terms', version: terms });
    const [again] = await rows(userId);
    expect(first!.version).toBe(terms);
    expect(again!.acceptedAt.toISOString()).toBe('2026-01-01T00:00:00.000Z');
    const two = await call('post', '/api/me/legal', cookie, { doc: 'privacy', version: privacy });
    expect(two.body.legalPending).toEqual([]);
  });

  it('a previous version does not count: the banner asks again', async () => {
    const { userId, cookie } = await hero();
    await accept(userId, 'terms', '2020-01-01');
    await accept(userId, 'privacy', privacy);
    expect((await me(cookie)).legalPending).toEqual(['terms']);
  });

  it('refuses another version, the limits consent, unknown docs, pending people and guests', async () => {
    const { userId, cookie } = await hero();
    const stale = await call('post', '/api/me/legal', cookie, {
      doc: 'terms',
      version: '2020-01-01',
    });
    expect(stale.status).toBe(400);
    expect(stale.body.error.details).toEqual({ reason: 'LEGAL_VERSION', version: terms });
    for (const body of [{ doc: 'limits', version: limits }, { doc: 'x', version: 'y' }, {}]) {
      expect((await call('post', '/api/me/legal', cookie, body)).status).toBe(400);
    }
    const p = await newcomer();
    const pending = await call('post', '/api/me/legal', p.cookie, { doc: 'terms', version: terms });
    expect(pending.status).toBe(403);
    const guest = await request(app)
      .post('/api/me/legal')
      .set('Cookie', 'nri_csrf=t')
      .set('X-CSRF-Token', 't')
      .send({ doc: 'terms', version: terms });
    expect(guest.status).toBe(401);
    expect(await rows(userId)).toEqual([]);
  });
});

describe('PUT /api/me/limits — consent', () => {
  const put = (cookie: string, body: object) => call('put', '/api/me/limits', cookie, body);

  it('non-empty limits need the consent; with it they are saved and it is remembered', async () => {
    const { userId, cookie } = await hero();
    const no = await put(cookie, { limits: ['без павуків'] });
    expect(no.status).toBe(422);
    expect(no.body.error).toMatchObject({
      code: 'LIMITS_CONSENT_REQUIRED',
      details: { version: limits },
    });
    expect((await me(cookie)).myLimits).toEqual([]);
    expect((await put(cookie, { limits: ['x'], consent: '2020-01-01' })).status).toBe(422);
    const yes = await put(cookie, { limits: ['без павуків'], consent: limits });
    expect(yes.status).toBe(200);
    expect(yes.body).toMatchObject({ myLimits: ['без павуків'], limitsConsent: true });
    expect(await docs(userId)).toEqual([`limits@${limits}`]);
    // Далі — без повторної згоди.
    expect((await put(cookie, { limits: ['без крові'] })).body.myLimits).toEqual(['без крові']);
  });

  it('limits saved before: kept, not consented; no acceptance of another document helps', async () => {
    const { userId, cookie } = await hero();
    await db
      .update(users)
      .set({ myLimits: ['стара'] })
      .where(eq(users.id, userId));
    await accept(userId, 'terms', terms);
    await accept(userId, 'limits', '2020-01-01');
    expect(await me(cookie)).toMatchObject({ myLimits: ['стара'], limitsConsent: false });
    expect((await put(cookie, { limits: ['стара'] })).status).toBe(422);
    expect((await me(cookie)).myLimits).toEqual(['стара']);
  });

  it('clearing needs no consent and withdraws it (all versions), other documents stay', async () => {
    const { userId, cookie } = await hero();
    await accept(userId, 'limits', '2020-01-01');
    await accept(userId, 'terms', terms);
    await put(cookie, { limits: ['x'], consent: limits });
    const res = await put(cookie, { limits: [], consent: limits });
    expect(res.body).toMatchObject({ myLimits: [], limitsConsent: false });
    expect(await docs(userId)).toEqual([`terms@${terms}`]);
    expect((await put(cookie, { limits: ['x'] })).status).toBe(422);
  });
});

describe('deletion', () => {
  it('soft deletion keeps the acceptances, erasing removes them', async () => {
    const { userId } = await hero();
    await accept(userId, 'terms', terms);
    await accept(userId, 'limits', limits);
    await deleteAccount(deps, userId);
    expect(await rows(userId)).toHaveLength(2);
    const other = await createUser(db, { nickname: 'Other' });
    await accept(other.id, 'terms', terms);
    await eraseAccount(deps, other.id);
    expect(await rows(other.id)).toEqual([]);
  });
});
