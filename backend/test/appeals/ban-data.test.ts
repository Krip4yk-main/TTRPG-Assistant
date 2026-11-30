import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { eq } from 'drizzle-orm';
import { BAN_WIPE_DAYS } from '@nri/shared';
import { createApp } from '../../src/app.js';
import { createSession } from '../../src/auth/session.service.js';
import {
  authIdentities,
  identityTombstones,
  sanctionAppeals,
  sanctions,
  sessions,
  users,
} from '../../src/db/schema/index.js';
import { runBanWipe } from '../../src/moderation/ban-wipe.js';
import { expireSanctions } from '../../src/moderation/sanctions.jobs.js';
import { imposeSanction, liftSanction } from '../../src/moderation/sanctions.service.js';
import { banUser } from '../../src/users/users.service.js';
import { closeDeps, createUser, resetDb, testDeps } from '../helpers.js';

const base = await testDeps();
const { db, redis } = base;
const dev = await testDeps({ NODE_ENV: 'development', DEV_LOGIN_ENABLED: 'true' });
dev.redis.disconnect();
const app = createApp({ ...dev, db, redis });

const DAY = 86_400_000;
let adminId = 0;
beforeEach(async () => {
  await redis.flushdb();
  await resetDb(db);
  adminId = (await createUser(db, { nickname: 'Admin', role: 'admin' })).id;
});
afterAll(async () => {
  await redis.flushdb();
  await closeDeps(base);
  await closeDeps(dev);
});

type Method = 'get' | 'post' | 'delete';
const req = (method: Method, path: string, body?: object, cookie = '') =>
  request(app)
    [method](path)
    .set('Cookie', ['nri_csrf=t', cookie].filter(Boolean).join('; '))
    .set('X-CSRF-Token', 't')
    .send(body);
const devLogin = (cookie = '') => req('post', '/api/auth/dev-login', { nickname: 'Bad' }, cookie);
const cookieOf = (res: request.Response, name = 'nri_ban_data') =>
  ((res.headers['set-cookie'] as unknown as string[] | undefined) ?? [])
    .map((c) => c.split(';')[0]!)
    .find((c) => c.startsWith(`${name}=`) && c !== `${name}=`);
const data = (cookie = '') => req('get', '/api/appeals/data', undefined, cookie);
const act = (action: string, cookie = '', extra: object = { confirm: true }) =>
  req('post', '/api/appeals/data', { action, ...extra }, cookie);

const row = async (id: number) => (await db.select().from(users).where(eq(users.id, id)))[0]!;

async function person() {
  expect((await devLogin()).status).toBe(200);
  const [u] = await db.select().from(users).where(eq(users.nickname, 'Bad'));
  return u!;
}
const ban = (userId: number, duration = '30d') =>
  imposeSanction(base, adminId, userId, { type: 'global_ban', duration, reason: 'Шахрайство' });

/** Вхід забаненого: токен апеляції й кука дозволу. */
async function bannedLogin() {
  const res = await devLogin();
  expect(res.status).toBe(403);
  return {
    cookie: cookieOf(res)!,
    appealToken: res.body.error.details.appealToken as string,
  };
}

describe('the grant', () => {
  it('comes as an httpOnly cookie with the ban refusal (login and mid-session), hashed in Redis', async () => {
    const u = await person();
    await ban(u.id);
    const res = await devLogin();
    const raw = (res.headers['set-cookie'] as unknown as string[]).find((c) =>
      c.startsWith('nri_ban_data='),
    )!;
    expect(raw).toMatch(/HttpOnly/i);
    expect(raw).toMatch(/SameSite=Lax/i);
    expect(raw).toMatch(/Path=\/api(;|$)/);
    expect(raw).not.toMatch(/Secure/i);
    expect(JSON.stringify(res.body)).not.toContain(cookieOf(res)!.split('=')[1]!);
    const keys = await redis.keys('bandata:*');
    expect(keys).toHaveLength(1);
    expect(keys[0]).not.toContain(cookieOf(res)!.split('=')[1]!);
    expect(await redis.ttl(keys[0]!)).toBeLessThanOrEqual(1800);
    // Новий вхід у цьому браузері гасить попередній дозвіл.
    await devLogin(cookieOf(res));
    expect(await redis.keys('bandata:*')).toHaveLength(1);
    expect((await data(cookieOf(res))).status).toBe(404);
  });

  it('is Secure in production', async () => {
    const prod = await testDeps({
      NODE_ENV: 'production',
      PUBLIC_BASE_URL: 'https://nri.example',
    });
    prod.redis.disconnect();
    const u = await createUser(db, { nickname: 'Mid' });
    const { token } = await createSession(base, u.id, {});
    await banUser(base, u.id);
    const res = await request(createApp({ ...prod, db, redis }))
      .get('/api/me')
      .set('Cookie', `nri_sid=${token}`);
    expect(res.status).toBe(403);
    const raw = (res.headers['set-cookie'] as unknown as string[]).find((c) =>
      c.startsWith('nri_ban_data='),
    );
    expect(raw).toMatch(/Secure/);
    await closeDeps(prod);
  });

  it('mid-session ban gives it too; a successful login of someone drops it', async () => {
    const u = await createUser(db, { nickname: 'Mid' });
    const { token } = await createSession(base, u.id, {});
    await banUser(base, u.id);
    const res = await req('get', '/api/me', undefined, `nri_sid=${token}`);
    expect(res.body.error.code).toBe('ACCOUNT_BANNED');
    const cookie = cookieOf(res)!;
    expect((await data(cookie)).status).toBe(200);
    expect((await devLogin(cookie)).status).toBe(200);
    expect((await data(cookie)).status).toBe(404);
  });

  it('opens nothing else; the appeal token does not open the data', async () => {
    const u = await person();
    await ban(u.id);
    const { cookie, appealToken } = await bannedLogin();
    for (const path of ['/api/me', '/api/auth/restore', '/api/me/sanctions']) {
      expect([401, 404]).toContain((await req('get', path, undefined, cookie)).status);
    }
    const value = cookie.split('=')[1]!;
    expect((await req('post', '/api/appeals', { appealToken: value, message: 'x' })).status).toBe(
      401,
    );
    expect((await data(`nri_ban_data=${appealToken}`)).status).toBe(404);
    expect((await act('erase', `nri_ban_data=${appealToken}`)).status).toBe(404);
    expect((await data()).status).toBe(404);
    expect((await row(u.id)).status).toBe('active');
  });

  it('needs CSRF and an explicit confirmation; DELETE drops it', async () => {
    const u = await person();
    await ban(u.id);
    const { cookie } = await bannedLogin();
    const bare = await request(app)
      .post('/api/appeals/data')
      .set('Cookie', cookie)
      .send({ action: 'erase', confirm: true });
    expect(bare.status).toBe(403);
    for (const extra of [{}, { confirm: false }, { confirm: 'true' }]) {
      expect((await act('erase', cookie, extra)).status).toBe(400);
    }
    expect((await act('restore', cookie)).status).toBe(400);
    expect((await row(u.id)).status).toBe('active');
    expect((await req('delete', '/api/appeals/data', undefined, cookie)).status).toBe(204);
    expect((await data(cookie)).status).toBe(404);
  });

  it('does not survive the unban, nor work for the next ban', async () => {
    const u = await person();
    const s = await ban(u.id);
    const { cookie } = await bannedLogin();
    await liftSanction(base, adminId, s.id);
    await ban(u.id);
    expect((await act('erase', cookie)).status).toBe(404);
    expect((await row(u.id)).status).toBe('active');
    const fresh = await bannedLogin();
    await db.update(users).set({ isBanned: false }).where(eq(users.id, u.id));
    expect((await act('erase', fresh.cookie)).status).toBe(404);
    expect((await row(u.id)).status).toBe('active');
  });
});

describe('a temporary ban', () => {
  it('shows the end and both actions', async () => {
    const u = await person();
    const s = await ban(u.id);
    const { cookie } = await bannedLogin();
    const res = await data(cookie);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toEqual({
      permanent: false,
      endsAt: s.endsAt,
      wipeAt: null,
      wipePaused: false,
      actions: ['delete', 'erase'],
    });
  });

  it('soft deletion: the ban stays, the appeal still works, restoring works after the end', async () => {
    const u = await person();
    const s = await ban(u.id, '7d');
    const { cookie, appealToken } = await bannedLogin();
    const res = await act('delete', cookie);
    expect(res.status).toBe(204);
    expect(await row(u.id)).toMatchObject({
      status: 'deleted',
      isBanned: true,
      deletedNickname: 'Bad',
      birthDate: '2000-01-01',
    });
    expect((await act('erase', cookie)).status).toBe(404);
    expect(await db.select().from(sessions)).toEqual([]);

    // Вхід — далі екран бану, а не відновлення; стерти ще можна, апелювати теж.
    const again = await bannedLogin();
    expect((await data(again.cookie)).body.actions).toEqual(['erase']);
    expect((await act('delete', again.cookie)).status).toBe(403);
    const appeal = await req('post', '/api/appeals', { appealToken, message: 'Прошу' });
    expect(appeal.status).toBe(201);
    expect(await db.select().from(sanctionAppeals)).toHaveLength(1);

    await expireSanctions(base, new Date(new Date(s.endsAt!).getTime()));
    const back = await devLogin();
    expect(back.status).toBe(409);
    expect(back.body.error.code).toBe('ACCOUNT_DELETED');
    const restored = await req('post', '/api/auth/restore', {}, cookieOf(back, 'nri_restore')!);
    expect(restored.status).toBe(200);
    expect(await row(u.id)).toMatchObject({ status: 'active', nickname: 'Bad', isBanned: false });
  });

  it('erasing: tombstones stay banned until the end, then lift', async () => {
    const u = await person();
    const s = await ban(u.id, '7d');
    const { cookie, appealToken } = await bannedLogin();
    expect((await act('erase', cookie)).status).toBe(204);
    expect(await row(u.id)).toMatchObject({ status: 'deleted', isBanned: true, birthDate: null });
    expect(await db.select().from(authIdentities)).toEqual([]);
    expect((await db.select().from(identityTombstones))[0]).toMatchObject({ isBanned: true });
    const refused = await devLogin();
    expect(refused.status).toBe(403);
    expect(refused.body.error.code).toBe('IDENTITY_BANNED');
    // Апелювати стертому вже нема про що.
    expect((await req('post', '/api/appeals', { appealToken, message: 'x' })).status).toBe(401);
    await expireSanctions(base, new Date(s.endsAt!));
    expect((await devLogin()).status).toBe(200);
  });

  it('an already soft-deleted account can be erased', async () => {
    const u = await person();
    await ban(u.id);
    await act('delete', (await bannedLogin()).cookie);
    expect((await act('erase', (await bannedLogin()).cookie)).status).toBe(204);
    expect(await row(u.id)).toMatchObject({ deletedNickname: null, birthDate: null });
  });

  it('two parallel requests: one wins', async () => {
    const u = await person();
    await ban(u.id);
    const { cookie } = await bannedLogin();
    const results = await Promise.all([act('delete', cookie), act('erase', cookie)]);
    expect(results.map((r) => r.status).sort()).toEqual([204, 404]);
  });
});

describe('a permanent ban', () => {
  it('erase only, before the date; an undecided appeal does not forbid it', async () => {
    const u = await person();
    const s = await ban(u.id, 'permanent');
    const first = await bannedLogin();
    const { body } = await data(first.cookie);
    expect(body).toEqual({
      permanent: true,
      endsAt: null,
      wipeAt: new Date(new Date(s.startsAt).getTime() + BAN_WIPE_DAYS * DAY).toISOString(),
      wipePaused: false,
      actions: ['erase'],
    });
    const no = await act('delete', first.cookie);
    expect(no.status).toBe(403);
    expect((await row(u.id)).status).toBe('active');
    const { appealToken } = first;
    await req('post', '/api/appeals', { appealToken, message: 'Прошу' });
    expect((await data(first.cookie)).body).toMatchObject({ wipeAt: null, wipePaused: true });
    expect((await act('erase', first.cookie)).status).toBe(204);
    expect((await devLogin()).body.error.code).toBe('IDENTITY_BANNED');
  });

  it('a ban by the flag alone: erase only, no date; a wiped account has no ban screen', async () => {
    const u = await person();
    await banUser(base, u.id);
    const flag = await bannedLogin();
    expect((await data(flag.cookie)).body).toMatchObject({
      permanent: true,
      wipeAt: null,
      actions: ['erase'],
    });
    await db.update(users).set({ isBanned: false }).where(eq(users.id, u.id));
    await ban(u.id, 'permanent');
    const { cookie } = await bannedLogin();
    await db
      .update(sanctions)
      .set({ startsAt: new Date(Date.now() - 31 * DAY), wipeNotifiedAt: new Date(0 + 1) });
    await runBanWipe({ ...dev, db, redis }, new Date());
    expect((await row(u.id)).birthDate).toBeNull();
    expect((await data(cookie)).status).toBe(404);
    expect((await act('erase', cookie)).status).toBe(404);
  });
});
