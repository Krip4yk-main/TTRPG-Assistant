import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { and, eq } from 'drizzle-orm';
import { DEACTIVATED_KEEP_DAYS } from '@nri/shared';
import { createApp } from '../../src/app.js';
import type { OAuthProvider } from '../../src/auth/providers/oauth.js';
import { hashToken } from '../../src/auth/session.service.js';
import { linkIdentity, resolveLogin, subjectHash } from '../../src/auth/identity.service.js';
import type { Db } from '../../src/db/client.js';
import {
  authIdentities,
  availabilitySlots,
  calendarFeeds,
  entityViews,
  events,
  games,
  gmBlacklist,
  hiddenProfileGames,
  identityTombstones,
  notes,
  notificationPrefs,
  notifications,
  ratingReminderLog,
  sanctionAppeals,
  sessions,
  telegramOutbox,
  userProfiles,
  userSettings,
  users,
} from '../../src/db/schema/index.js';
import { banUser, deleteAccount, eraseAccount } from '../../src/users/users.service.js';
import { imposeSanction, liftSanction } from '../../src/moderation/sanctions.service.js';
import { sendRatingDeadlines } from '../../src/ratings/ratings.reminders.js';
import {
  closeDeps,
  createUser,
  DEADLOCK,
  failingDb,
  resetDb,
  TEST_PEPPER,
  testDeps,
} from '../helpers.js';
import { harness } from '../games/fixtures.js';
import { at, DAY, ratingFixtures } from '../ratings/fixtures.js';
import { sign, TEST_BOT_TOKEN } from '../auth/telegram-sign.js';

const OWNER_TG = '900900';
const base = await testDeps({
  TELEGRAM_BOT_TOKEN: TEST_BOT_TOKEN,
  OWNER_TELEGRAM_ID: OWNER_TG,
});
const fake: OAuthProvider = {
  id: 'google',
  createAuthorizationUrl: async ({ state }) => new URL(`https://accounts.example/a?state=${state}`),
  exchange: async () => ({
    provider: 'google',
    subject: 'g-1',
    displayName: 'Gina',
    avatarUrl: 'https://img.example.com/g.png',
  }),
};
const deps = { ...base, oauthProviders: { google: fake } };
const { db, redis } = deps;
const app = createApp(deps);
const { login, createGame, userWithAge } = harness(deps, app);
const fx = ratingFixtures(db);

beforeEach(async () => {
  await redis.flushdb();
  await resetDb(db);
});
afterAll(async () => {
  await redis.flushdb();
  await closeDeps(base);
});

type Agent = ReturnType<typeof request.agent>;
const cookies = (res: request.Response) =>
  ((res.headers['set-cookie'] ?? []) as unknown as string[]).join('\n');
const userRow = async (id: number) => (await db.select().from(users).where(eq(users.id, id)))[0]!;

/** Браузер із CSRF-кукою. */
async function browser(a = app) {
  const agent = request.agent(a);
  const csrf = /nri_csrf=([^;]+)/.exec(cookies(await agent.get('/api/auth/ping')))![1]!;
  const send = (method: 'post' | 'delete', path: string, body?: object) =>
    agent[method](path).set('X-CSRF-Token', csrf).send(body);
  return { agent, send };
}
async function google(agent: Agent, returnTo = '') {
  const start = await agent.get(`/api/auth/google/start${returnTo && `?returnTo=${returnTo}`}`);
  const state = new URL(start.headers.location as string).searchParams.get('state');
  return agent.get(`/api/auth/google/callback?code=c&state=${state}`);
}
const widget = (id: string) =>
  sign({ id, first_name: 'Ada', auth_date: String(Math.floor(Date.now() / 1000)) });

/** Видалений акаунт із прив'язаними Google і Telegram. */
async function deletedHero(patch: Partial<typeof users.$inferInsert> = {}) {
  const u = await createUser(db, {
    nickname: 'Hero',
    birthDate: '1990-05-05',
    myLimits: ['без павуків'],
    ...patch,
  });
  await db.insert(authIdentities).values([
    {
      userId: u.id,
      provider: 'google',
      subject: 'g-1',
      avatarUrl: 'https://img.example.com/g.png',
    },
    { userId: u.id, provider: 'telegram', subject: '777' },
  ]);
  await db.insert(userProfiles).values({ userId: u.id, bio: 'bio' });
  await db.insert(availabilitySlots).values({ userId: u.id, weekday: 1, startMin: 0, endMin: 60 });
  await deleteAccount(deps, u.id);
  return u;
}

/** Браузер, що вже увійшов у видалений акаунт і має дозвіл. */
async function granted(a = app, returnTo = '') {
  const b = await browser(a);
  const res = await google(b.agent, returnTo);
  expect(res.headers.location).toBe(`/account/restore${returnTo && `?returnTo=${returnTo}`}`);
  return { ...b, res };
}

describe('login into a deleted account', () => {
  it('OAuth: no session, a hashed one-time grant in an httpOnly cookie, redirect to /account/restore', async () => {
    const u = await deletedHero();
    const { res, agent } = await granted(app, '%2Fgames%2F5');
    expect(cookies(res)).not.toMatch(/nri_sid=[^;]/);
    const cookie = /nri_restore=([^;]+);.*/.exec(cookies(res))!;
    expect(cookie[0]).toMatch(/HttpOnly/);
    expect(cookie[0]).toMatch(/SameSite=Lax/);
    expect(cookie[0]).toMatch(/Max-Age=600/);
    expect(await redis.keys('restore:*')).toEqual([`restore:${hashToken(cookie[1]!)}`]);
    expect(await redis.ttl(`restore:${hashToken(cookie[1]!)}`)).toBeLessThanOrEqual(600);
    expect(await db.select().from(sessions)).toEqual([]);
    expect(await db.select().from(users)).toHaveLength(1);
    const info = await agent.get('/api/auth/restore');
    expect(info.status).toBe(200);
    expect(info.headers['cache-control']).toBe('no-store');
    expect(info.body).toEqual({
      nickname: 'Hero',
      deletedAt: (await userRow(u.id)).deletedAt!.toISOString(),
      eraseAt: new Date(
        (await userRow(u.id)).deletedAt!.getTime() + DEACTIVATED_KEEP_DAYS * 86_400_000,
      ).toISOString(),
    });
    // Сам дозвіл нічого не відкриває.
    expect((await agent.get('/api/me')).status).toBe(401);
  });

  it('production: the grant cookie is Secure', async () => {
    await deletedHero();
    const prod = createApp({ ...deps, env: { ...deps.env, NODE_ENV: 'production' } });
    const agent = request.agent(prod);
    const start = await agent.get('/api/auth/google/start');
    const state = new URL(start.headers.location as string).searchParams.get('state');
    const res = await request(prod)
      .get(`/api/auth/google/callback?code=c&state=${state}`)
      .set('Cookie', `nri_oauth=${state}`);
    expect(/nri_restore=.*/.exec(cookies(res))![0]).toMatch(/Secure/);
  });

  it('Telegram widget and dev login: 409 ACCOUNT_DELETED with { restore: true }', async () => {
    const u = await deletedHero();
    const b = await browser();
    const res = await b.send('post', '/api/auth/telegram?returnTo=%2Fgames%2F7', widget('777'));
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: { code: 'ACCOUNT_DELETED', details: { restore: true } } });
    const done = await b.send('post', '/api/auth/restore');
    expect(done.body.returnTo).toBe('/games/7');
    await deleteAccount(deps, u.id);

    await db.insert(authIdentities).values({ userId: u.id, provider: 'dev', subject: 'DevHero' });
    const d = await testDeps({ NODE_ENV: 'development', DEV_LOGIN_ENABLED: 'true' });
    d.redis.disconnect();
    const dev = await browser(createApp({ ...d, db, redis }));
    const devRes = await dev.send('post', '/api/auth/dev-login', { nickname: 'DevHero' });
    expect(devRes.status).toBe(409);
    expect(devRes.body.error).toEqual({ code: 'ACCOUNT_DELETED', details: { restore: true } });
    expect(await db.select().from(sessions)).toEqual([]);
    const back = await dev.send('post', '/api/auth/restore');
    expect(back.status).toBe(200);
  });

  it('an erased account with a stray identity is not restorable', async () => {
    const u = await deletedHero();
    await db
      .update(users)
      .set({ birthDate: null, deletedNickname: null })
      .where(eq(users.id, u.id));
    const b = await browser();
    expect((await google(b.agent)).headers.location).toBe('/login?error=UNAUTHENTICATED');
    expect((await b.send('post', '/api/auth/telegram', widget('777'))).status).toBe(401);
    expect(await redis.keys('restore:*')).toEqual([]);
  });

  it('the identity of a deleted account cannot be linked elsewhere (site, bot)', async () => {
    await deletedHero();
    const other = await createUser(db, { nickname: 'Other' });
    await expect(
      linkIdentity(deps, other.id, { provider: 'google', subject: 'g-1' }),
    ).rejects.toMatchObject({ status: 409, code: 'IDENTITY_TAKEN' });
    await redis.set('tglink:tok', String(other.id));
    const bot = await request(app)
      .post('/api/internal/telegram/link')
      .set('X-Internal-Key', deps.env.INTERNAL_API_KEY)
      .send({ token: 'tok', telegramId: '777', displayName: 'T' });
    expect(bot.status).toBe(409);
    expect(bot.body.error.code).toBe('IDENTITY_TAKEN');
  });

  it('a link in flight during the deletion leaves no identity behind', async () => {
    const u = await createUser(db, { nickname: 'Late' });
    let result: Promise<unknown>;
    await db.transaction(async (tx) => {
      await tx.update(users).set({ status: 'deleted' }).where(eq(users.id, u.id));
      result = linkIdentity(deps, u.id, { provider: 'google', subject: 'late' }).catch(
        (e: unknown) => e,
      );
      await new Promise((r) => setTimeout(r, 200));
    });
    expect(await result!).toMatchObject({ code: 'NOT_FOUND' });
    expect(await db.select().from(authIdentities)).toEqual([]);
  });
});

describe('POST /api/auth/restore', () => {
  it('restores the account and opens a session; the grant is one-time', async () => {
    const u = await deletedHero({ role: 'moderator' });
    // Сліди попереднього образу під час оновлення кластера.
    await db.insert(sessions).values({
      userId: u.id,
      tokenHash: hashToken('old'),
      expiresAt: new Date(Date.now() + DAY),
    });
    await db
      .insert(calendarFeeds)
      .values({ userId: u.id, tokenHash: hashToken('feed'), createdAt: new Date() });
    const [n] = await db
      .insert(notifications)
      .values({
        userId: u.id,
        type: 'session.reminder',
        category: 'reminders',
        payload: {} as never,
      })
      .$returningId();
    await db.insert(telegramOutbox).values({
      notificationId: n!.id,
      userId: u.id,
      chatId: '777',
      kind: 'session.reminder',
      params: {} as never,
    });

    const b = await granted(app, '%2Fgames%2F5');
    const res = await b.send('post', '/api/auth/restore');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ returnTo: '/games/5', nicknameChanged: false });
    expect(res.body.user).toMatchObject({
      id: u.id,
      nickname: 'Hero',
      role: 'user',
      status: 'active',
      avatarUrl: 'https://img.example.com/g.png',
      birthDate: '1990-05-05',
      myLimits: ['без павуків'],
    });
    expect(cookies(res)).toMatch(/nri_sid=[^;]/);
    expect(cookies(res)).toMatch(/nri_restore=;/);
    expect(await userRow(u.id)).toMatchObject({ deletedNickname: null, deletedAt: null });
    expect((await b.agent.get('/api/me')).status).toBe(200);
    const left = await db.select().from(sessions);
    expect(left).toHaveLength(1);
    expect(left[0]!.tokenHash).not.toBe(hashToken('old'));
    expect(await db.select().from(calendarFeeds)).toEqual([]);
    expect((await db.select().from(telegramOutbox))[0]!.status).toBe('failed');
    expect(await db.select().from(availabilitySlots)).toHaveLength(1);
    expect(await db.select().from(events).where(eq(events.type, 'user.restored'))).toHaveLength(1);
    expect(await redis.keys('restore:*')).toEqual([]);
    expect((await b.send('post', '/api/auth/restore')).status).toBe(404);
  });

  it('is bound to the browser and protected from CSRF', async () => {
    const u = await deletedHero();
    const { agent } = await granted();
    const stranger = await browser();
    expect((await stranger.agent.get('/api/auth/restore')).status).toBe(404);
    expect((await stranger.send('post', '/api/auth/restore')).status).toBe(404);
    expect((await stranger.send('post', '/api/auth/restore/erase')).status).toBe(404);
    for (const path of ['/api/auth/restore', '/api/auth/restore/erase']) {
      const res = await agent.post(path);
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('CSRF');
    }
    expect((await agent.delete('/api/auth/restore')).status).toBe(403);
    expect((await userRow(u.id)).status).toBe('deleted');
  });

  it('cancel drops the cookie and the key', async () => {
    const u = await deletedHero();
    const b = await granted();
    const res = await b.send('delete', '/api/auth/restore');
    expect(res.status).toBe(204);
    expect(cookies(res)).toMatch(/nri_restore=;/);
    expect(await redis.keys('restore:*')).toEqual([]);
    expect((await b.agent.get('/api/auth/restore')).status).toBe(404);
    expect((await userRow(u.id)).status).toBe('deleted');
  });

  it('a cancelled grant cannot win even if the request already read it', async () => {
    const u = await deletedHero();
    for (const path of ['/api/auth/restore', '/api/auth/restore/erase']) {
      const b = await granted();
      // Запит уже прочитав дозвіл і чекає на рядок користувача; тим часом його скасовано.
      let pending: Promise<request.Response>;
      await db.transaction(async (tx) => {
        await tx.select().from(users).where(eq(users.id, u.id)).for('update');
        pending = b.send('post', path).then((r) => r);
        await new Promise((r) => setTimeout(r, 300));
        await redis.flushdb();
      });
      expect((await pending!).status).toBe(404);
      expect(await userRow(u.id)).toMatchObject({ status: 'deleted', deletedNickname: 'Hero' });
    }
    expect(await db.select().from(authIdentities)).toHaveLength(2);
  });

  it('a successful login in the same browser drops the grant; a new grant replaces the old one', async () => {
    await deletedHero();
    const b = await granted();
    await google(b.agent);
    expect(await redis.keys('restore:*')).toHaveLength(1);
    const res = await b.send('post', '/api/auth/telegram', widget('1234'));
    expect(res.status).toBe(200);
    expect(cookies(res)).toMatch(/nri_restore=;/);
    expect(await redis.keys('restore:*')).toEqual([]);
  });

  it('a grant of an earlier deletion does not work for a later one', async () => {
    const u = await deletedHero();
    const stale = await granted();
    await db
      .update(users)
      .set({ deletedAt: new Date(Date.now() + 60_000) })
      .where(eq(users.id, u.id));
    expect((await stale.agent.get('/api/auth/restore')).status).toBe(404);
    const again = await granted();
    await db
      .update(users)
      .set({ deletedAt: new Date(Date.now() + 120_000) })
      .where(eq(users.id, u.id));
    expect((await again.send('post', '/api/auth/restore')).status).toBe(404);
    expect((await userRow(u.id)).status).toBe('deleted');
  });

  it('parallel restores and erases: exactly one wins', async () => {
    for (let i = 0; i < 4; i++) {
      await redis.flushdb();
      await resetDb(db);
      const u = await deletedHero();
      const [a, b] = [await granted(), await granted()];
      const results = await Promise.all([
        a.send('post', '/api/auth/restore'),
        a.send('post', '/api/auth/restore'),
        b.send('post', '/api/auth/restore/erase'),
      ]);
      const codes = results.map((r) => r.status).sort();
      expect(codes.filter((c) => c === 200 || c === 204)).toHaveLength(1);
      expect(codes.filter((c) => c === 404)).toHaveLength(2);
      const row = await userRow(u.id);
      if (results[2].status === 204) {
        expect(row).toMatchObject({ status: 'deleted', deletedNickname: null, birthDate: null });
      } else expect(row).toMatchObject({ status: 'active', nickname: 'Hero' });
    }
  }, 30_000);

  it('a transient failure keeps the grant; a deadlock is retried', async () => {
    const u = await deletedHero();
    const b = await granted();
    const cookie = (await redis.keys('restore:*'))[0]!;
    const token = /nri_restore=([^;]+)/.exec(cookies(b.res))![1]!;
    const post = (d: Db) =>
      request(createApp({ ...deps, db: d }))
        .post('/api/auth/restore')
        .set('Cookie', `nri_restore=${token}; nri_csrf=t`)
        .set('X-CSRF-Token', 't');
    const lost = Object.assign(new Error('lost'), { code: 'PROTOCOL_CONNECTION_LOST' });
    expect((await post(failingDb(db, lost, 1))).status).toBe(500);
    expect(await redis.exists(cookie)).toBe(1);
    expect((await post(failingDb(db, DEADLOCK, 1))).status).toBe(200);
    expect((await userRow(u.id)).status).toBe('active');
  });

  it('a nickname given away during a rollout: another one, never a failure', async () => {
    const u = await deletedHero();
    await createUser(db, { nickname: 'hero' });
    const b = await granted();
    const res = await b.send('post', '/api/auth/restore');
    expect(res.status).toBe(200);
    expect(res.body.nicknameChanged).toBe(true);
    expect(res.body.user.nickname).toMatch(/^Hero_[a-z0-9]{5}$/);
    expect(await userRow(u.id)).toMatchObject({ status: 'active', deletedNickname: null });
  });

  it('a 32-character taken nickname and a lost nickname (NULL) both give a valid one', async () => {
    const long = 'x'.repeat(32);
    const u = await deletedHero({ nickname: long });
    await createUser(db, { nickname: long });
    const res = await (await granted()).send('post', '/api/auth/restore');
    expect(res.body.user.nickname).toMatch(/^x{26}_[a-z0-9]{5}$/);

    await deleteAccount(deps, u.id);
    await db.update(users).set({ deletedNickname: null }).where(eq(users.id, u.id));
    const b = await granted();
    expect((await b.agent.get('/api/auth/restore')).body.nickname).toBeNull();
    const r2 = await b.send('post', '/api/auth/restore');
    expect(r2.status).toBe(200);
    expect(r2.body.nicknameChanged).toBe(true);
    expect(r2.body.user.nickname).toMatch(/^Гравець/);
  });

  it('rating deadlines that came due while deleted do not burst out; later ones still come', async () => {
    const gm = await createUser(db, { nickname: 'Gm' });
    const u = await createUser(db, { nickname: 'Hero', birthDate: '1990-05-05' });
    await db.insert(authIdentities).values({ userId: u.id, provider: 'google', subject: 'g-1' });
    // Підсумкове вікно закривається за добу — нагадування припало на час видалення.
    const now = Date.now();
    const soon = await fx.game(gm.id, { status: 'finished', finishedAt: at(now - 29 * DAY) });
    const later = await fx.game(gm.id, { status: 'finished', finishedAt: at(now - 25 * DAY) });
    for (const g of [soon, later]) {
      await fx.member(g, u.id, at(now - 60 * DAY));
      await fx.done(g, at(now - 40 * DAY), [u.id]);
    }
    await deleteAccount(deps, u.id);
    expect((await sendRatingDeadlines(deps, new Date(now))).map((n) => n.userId)).not.toContain(
      u.id,
    );
    await (await granted()).send('post', '/api/auth/restore');
    expect((await sendRatingDeadlines(deps, new Date(now))).map((n) => n.userId)).toEqual([gm.id]);
    const log = await db.select().from(ratingReminderLog).where(eq(ratingReminderLog.userId, u.id));
    expect(log.map((r) => r.gameId)).toEqual([soon]);
    const run = new Date(now + 4 * DAY);
    const due = await sendRatingDeadlines(deps, run, run);
    expect(due.map((n) => [n.userId, n.entityId])).toContainEqual([u.id, later]);
  });

  it('the owner bootstrap runs after a Telegram restore', async () => {
    const u = await deletedHero();
    await db
      .update(authIdentities)
      .set({ subject: OWNER_TG })
      .where(and(eq(authIdentities.userId, u.id), eq(authIdentities.provider, 'telegram')));
    const viaGoogle = await (await granted()).send('post', '/api/auth/restore');
    expect(viaGoogle.body.user.role).toBe('user');
    await deleteAccount(deps, u.id);
    const b = await browser();
    expect((await b.send('post', '/api/auth/telegram', widget(OWNER_TG))).status).toBe(409);
    const res = await b.send('post', '/api/auth/restore');
    expect(res.body.user.role).toBe('owner');
  });
});

describe('bans', () => {
  const admin = () => createUser(db, { nickname: 'Adm', role: 'admin' });
  const BAN = { type: 'global_ban', reason: 'Порушення правил', duration: 'permanent' };

  it('banned at login (Google, Telegram): the usual ban path, no grant; the appeal works', async () => {
    const u = await deletedHero();
    await imposeSanction(deps, (await admin()).id, u.id, BAN);
    const b = await browser();
    const res = await google(b.agent);
    expect(res.headers.location).toMatch(/^\/login\?error=ACCOUNT_BANNED&appeal=/);
    const tg = await b.send('post', '/api/auth/telegram', widget('777'));
    expect(tg.status).toBe(403);
    expect(tg.body.error.code).toBe('ACCOUNT_BANNED');
    expect(await redis.keys('restore:*')).toEqual([]);
    const appeal = await b.send('post', '/api/appeals', {
      appealToken: tg.body.error.details.appealToken,
      message: 'Прошу переглянути',
    });
    expect(appeal.status).toBe(201);
    expect(await db.select().from(sanctionAppeals)).toHaveLength(1);
  });

  it('banned at dev login', async () => {
    const u = await deletedHero();
    await db.insert(authIdentities).values({ userId: u.id, provider: 'dev', subject: 'DevHero' });
    await banUser(deps, u.id);
    const d = await testDeps({ NODE_ENV: 'development', DEV_LOGIN_ENABLED: 'true' });
    d.redis.disconnect();
    const dev = await browser(createApp({ ...d, db, redis }));
    const res = await dev.send('post', '/api/auth/dev-login', { nickname: 'DevHero' });
    expect(res.body.error.code).toBe('ACCOUNT_BANNED');
  });

  it('banned between the grant and the POST: refused, the grant is gone; unban → restore', async () => {
    const u = await deletedHero();
    const a = await admin();
    const b = await granted();
    const c = await granted();
    const s = await imposeSanction(deps, a.id, u.id, BAN);
    const res = await b.send('post', '/api/auth/restore');
    expect(res.status).toBe(403);
    expect(res.body.error).toMatchObject({
      code: 'ACCOUNT_BANNED',
      details: { appealSent: false },
    });
    const er = await c.send('post', '/api/auth/restore/erase');
    expect(er.status).toBe(403);
    expect((await userRow(u.id)).status).toBe('deleted');
    expect(await redis.keys('restore:*')).toEqual([]);

    await liftSanction(deps, a.id, s.id);
    const done = await (await granted()).send('post', '/api/auth/restore');
    expect(done.status).toBe(200);
    expect(done.body.user).toMatchObject({ nickname: 'Hero', status: 'active' });
  });

  it('an erased account: appeal tokens no longer work', async () => {
    const u = await createUser(db, { nickname: 'Gone', birthDate: '1990-01-01', isBanned: true });
    await redis.set('appeal:tok', String(u.id));
    await eraseAccount(deps, u.id);
    const b = await browser();
    const res = await b.send('post', '/api/appeals', { appealToken: 'tok', message: 'x' });
    expect(res.status).toBe(401);
  });
});

describe('erase forever', () => {
  /** Усе особисте, що має зникнути. */
  async function litter(userId: number) {
    const gm = await userWithAge(30, 'Gm');
    const gameId = await createGame(gm.cookie);
    await db.insert(hiddenProfileGames).values({ userId, gameId });
    await db.insert(userSettings).values({ userId });
    await db.insert(notificationPrefs).values({ userId, telegram: {}, reminderOffsets: [60] });
    const [n] = await db
      .insert(notifications)
      .values({ userId, type: 'session.reminder', category: 'reminders', payload: {} as never })
      .$returningId();
    await db.insert(telegramOutbox).values({
      notificationId: n!.id,
      userId,
      chatId: '777',
      kind: 'session.reminder',
      params: {} as never,
      status: 'sent',
    });
    await db
      .insert(entityViews)
      .values({ userId, entityType: 'game', entityId: gameId, viewedAt: new Date() });
    await db.insert(gmBlacklist).values({ gmUserId: userId, userId: gm.id });
    await db.insert(notes).values([
      { scope: 'game_private', gameId, userId, body: 'моє' },
      { scope: 'game_shared', gameId, userId, body: 'спільне' },
    ]);
    return gm;
  }
  async function expectErased(userId: number) {
    expect(await userRow(userId)).toMatchObject({
      status: 'deleted',
      nickname: null,
      deletedNickname: null,
      birthDate: null,
      myLimits: [],
      avatarUrl: null,
    });
    for (const t of [
      authIdentities,
      userProfiles,
      hiddenProfileGames,
      availabilitySlots,
      userSettings,
      notificationPrefs,
      notifications,
      telegramOutbox,
      entityViews,
    ] as const) {
      expect(await db.select().from(t).where(eq(t.userId, userId))).toEqual([]);
    }
    expect(await db.select().from(gmBlacklist)).toEqual([]);
    expect((await db.select().from(notes)).map((n) => n.body)).toEqual(['спільне']);
    const tomb = await db
      .select()
      .from(identityTombstones)
      .where(eq(identityTombstones.userId, userId));
    expect(tomb.map((t) => t.subjectHash).sort()).toEqual(
      [
        subjectHash('google', 'g-1', TEST_PEPPER),
        subjectHash('telegram', '777', TEST_PEPPER),
      ].sort(),
    );
    expect(tomb.every((t) => !t.isBanned)).toBe(true);
  }

  it('a deleted account via the grant: no second cascade; the next login registers anew', async () => {
    const u = await deletedHero();
    await litter(u.id);
    const before = await db.select().from(events).where(eq(events.type, 'user.deleted'));
    const b = await granted();
    const res = await b.send('post', '/api/auth/restore/erase');
    expect(res.status).toBe(204);
    expect(cookies(res)).toMatch(/nri_restore=;/);
    expect(cookies(res)).not.toMatch(/nri_sid=[^;]/);
    await expectErased(u.id);
    const after = await db.select().from(events).where(eq(events.type, 'user.deleted'));
    expect(after).toHaveLength(before.length + 1);
    expect(after.at(-1)!.payload).toEqual({ erased: true });
    expect((await b.send('post', '/api/auth/restore')).status).toBe(404);
    const again = await resolveLogin(deps, { provider: 'google', subject: 'g-1' });
    expect(again.isNew).toBe(true);
    // Бан стертого закриває й нову реєстрацію способом, що лишився надгробком.
    await imposeSanction(
      deps,
      (await createUser(db, { nickname: 'Adm', role: 'admin' })).id,
      u.id,
      { type: 'global_ban', reason: 'Порушення правил', duration: 'permanent' },
    );
    await expect(
      resolveLogin(deps, { provider: 'telegram', subject: '777' }),
    ).rejects.toMatchObject({ code: 'IDENTITY_BANNED' });
  });

  it('POST /api/me/erase: an active account, with the cascade; not the owner, not pending', async () => {
    const u = await createUser(db, { nickname: 'Hero', birthDate: '1990-05-05' });
    await db.insert(authIdentities).values([
      { userId: u.id, provider: 'google', subject: 'g-1' },
      { userId: u.id, provider: 'telegram', subject: '777' },
    ]);
    await litter(u.id);
    const cookie = await login(u.id);
    const own = await createGame(cookie);
    const erase = (c: string) =>
      request(app).post('/api/me/erase').set('Cookie', c).set('X-CSRF-Token', 't');
    const res = await erase(cookie);
    expect(res.status).toBe(204);
    await expectErased(u.id);
    expect((await db.select().from(games).where(eq(games.id, own)))[0]!.status).toBe('cancelled');
    expect((await erase(cookie)).status).toBe(401);

    const owner = await createUser(db, { nickname: 'Boss', role: 'owner' });
    const r2 = await erase(await login(owner.id));
    expect(r2.status).toBe(409);
    expect(r2.body.error.code).toBe('OWNER_CANNOT_DELETE');
    const { userId } = await resolveLogin(deps, { provider: 'google', subject: 'p' });
    expect((await erase(await login(userId))).status).toBe(403);
    expect((await request(app).post('/api/me/erase').set('Cookie', cookie)).status).toBe(403);
  });

  it('a banned tombstone stays banned when a re-linked identity is erased', async () => {
    const u = await deletedHero();
    await db.insert(identityTombstones).values({
      provider: 'google',
      subjectHash: subjectHash('google', 'g-1', TEST_PEPPER),
      userId: null,
      isBanned: true,
    });
    await (await granted()).send('post', '/api/auth/restore/erase');
    const rows = await db.select().from(identityTombstones);
    // Заблокований — за колишнім власником; поруч — рядки стертого.
    expect(rows.filter((r) => r.isBanned).map((r) => r.userId)).toEqual([null]);
    expect(rows.filter((r) => r.userId === u.id).every((r) => !r.isBanned)).toBe(true);
    expect((await userRow(u.id)).status).toBe('deleted');
  });
});
