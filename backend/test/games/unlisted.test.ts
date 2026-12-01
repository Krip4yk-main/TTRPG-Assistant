import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { createApp } from '../../src/app.js';
import { channelPosts, gameMembers, games, gameTermChanges } from '../../src/db/schema/index.js';
import {
  CHANNEL_REPOST_MS,
  claimChannelPosts,
  markChannelSent,
  reconcileChannelPosts,
} from '../../src/telegram-channel/channel.service.js';
import { closeDeps, resetDb, testDeps } from '../helpers.js';
import { harness } from './fixtures.js';

const deps = await testDeps({ TELEGRAM_GAMES_CHANNEL_ID: '@nri_games' });
const { db, redis } = deps;
const app = createApp(deps);
const { userWithAge, call, createGame } = harness(deps, app);

beforeEach(async () => {
  await redis.flushdb();
  await resetDb(db);
});
afterAll(async () => {
  await redis.flushdb();
  await closeDeps(deps);
});

type User = Awaited<ReturnType<typeof userWithAge>>;
const ids = (xs: { id: number }[]) => xs.map((x) => x.id);
const found = async (u?: User) =>
  ids((await call('post', '/api/games/search', u?.cookie, {})).body.items);
const hide = (gm: User, id: number, unlisted = true) =>
  call('patch', `/api/games/${id}`, gm.cookie, { unlisted });

describe('приховати із загального пошуку', () => {
  it('типово вимкнено; PATCH без поля не міняє; копія переносить; лише майстер', async () => {
    const gm = await userWithAge(30);
    const other = await userWithAge(30);
    const id = await createGame(gm.cookie, {}, true);
    expect((await call('get', `/api/games/${id}`, gm.cookie)).body.unlisted).toBe(false);
    expect((await hide(other, id)).status).toBe(403);
    expect((await hide(gm, id)).body.unlisted).toBe(true);
    const res = await call('patch', `/api/games/${id}`, gm.cookie, { title: 'Інша' });
    expect(res.body.unlisted).toBe(true);
    expect((await call('post', `/api/games/${id}/clone`, gm.cookie)).body.unlisted).toBe(true);
    const mine = (await call('get', '/api/games/mine', gm.cookie)).body;
    expect(mine.find((g: { id: number }) => g.id === id).unlisted).toBe(true);
  });

  it('пошук, перелік майстрів і sitemap: немає, доки не показати; посилання відкривається', async () => {
    const gm = await userWithAge(30, 'Майстер');
    const player = await userWithAge(30);
    const id = await createGame(gm.cookie, {}, true);
    const inMap = async () =>
      (await request(app).get('/sitemap.xml')).text.includes(`/games/${id}<`);
    const gms = async () =>
      (await call('post', '/api/games/search/gms', player.cookie, {})).body.items.length;
    expect([await found(), await inMap(), await gms()]).toEqual([[id], true, 1]);
    await hide(gm, id);
    expect([await found(), await found(gm), await inMap(), await gms()]).toEqual([
      [],
      [],
      false,
      0,
    ]);
    for (const cookie of [undefined, player.cookie]) {
      expect((await call('get', `/api/games/${id}`, cookie)).status).toBe(200);
    }
    const og = (await request(app).get(`/api/og/games/${id}`)).text;
    expect(og).toContain('<meta property="og:description"');
    expect(og).toContain('<meta name="robots" content="noindex">');
    const applied = await call('post', `/api/games/${id}/applications`, player.cookie, {
      warningsAccepted: true,
      answers: [],
    });
    expect(applied.status).toBe(201);
    await hide(gm, id, false);
    expect([await found(), await inMap()]).toEqual([[id], true]);
  });

  it('зміна прапорця не «оновлює» гру й не сповіщає про умови', async () => {
    const gm = await userWithAge(30);
    const id = await createGame(gm.cookie, {}, true);
    const at = async () =>
      (await db.select({ at: games.updatedAt }).from(games).where(eq(games.id, id)))[0]!.at;
    const before = await at();
    await hide(gm, id);
    expect(await at()).toEqual(before);
    expect(await db.select().from(gameTermChanges)).toEqual([]);
  });

  it('профіль: у майстра — всім; у гравця — лише йому, майстрові й учасникам', async () => {
    const gm = await userWithAge(30);
    const player = await userWithAge(30);
    const mate = await userWithAge(30);
    const stranger = await userWithAge(30);
    const id = await createGame(gm.cookie, {}, true);
    await db.insert(gameMembers).values([
      { gameId: id, userId: player.id },
      { gameId: id, userId: mate.id, leftAt: new Date() },
    ]);
    await hide(gm, id);
    const profile = async (u: User, viewer?: User) =>
      (await call('get', `/api/users/${u.publicId}`, viewer?.cookie)).body;
    for (const v of [undefined, stranger]) {
      expect(ids((await profile(gm, v)).gamesAsGm)).toEqual([id]);
      expect((await profile(player, v)).gamesAsPlayer).toEqual([]);
    }
    for (const v of [player, gm, mate]) {
      expect(ids((await profile(player, v)).gamesAsPlayer)).toEqual([id]);
    }
  });

  it('черга гравців: не відкривається й запросити не можна', async () => {
    const gm = await userWithAge(30);
    const player = await userWithAge(30);
    const id = await createGame(gm.cookie, {}, true);
    await call('put', '/api/me/looking', player.cookie, {
      systemIds: [],
      genreIds: [],
      format: null,
      city: null,
      kind: null,
      language: null,
      freeOnly: false,
      about: '',
    });
    const complain = async () =>
      (await call('get', `/api/users/${player.publicId}`, gm.cookie)).body.canComplain;
    expect(await complain()).toBe(true);
    await hide(gm, id);
    const list = await call('get', '/api/players', gm.cookie);
    expect(list.body.error.code).toBe('PLAYERS_NO_OPEN_GAME');
    const invited = await call('post', `/api/players/${player.publicId}/invite`, gm.cookie, {
      gameId: id,
    });
    expect(invited.body.error.code).toBe('APPLICATION_CLOSED');
    expect(await complain()).toBe(false);
  });

  it('Telegram-канал: не публікується; опублікований допис прибирається; показали — знову', async () => {
    const gm = await userWithAge(30);
    const hidden = await createGame(gm.cookie, { showInChannel: true, unlisted: true }, true);
    await reconcileChannelPosts(deps);
    expect(await claimChannelPosts(deps, {})).toEqual([]);
    expect((await call('get', `/api/games/${hidden}`, gm.cookie)).body.channelPost).toBeNull();

    const id = await createGame(gm.cookie, { showInChannel: true }, true);
    const [send] = await claimChannelPosts(deps, {});
    expect(send).toMatchObject({ gameId: id, action: 'send' });
    await markChannelSent(deps, id, { action: 'send', messageId: 7 });
    await hide(gm, id);
    const [gone] = await claimChannelPosts(deps, {});
    expect(gone).toMatchObject({ gameId: id, action: 'delete', messageId: 7 });
    await markChannelSent(deps, id, { action: 'delete', messageId: 7 });
    await reconcileChannelPosts(deps);
    expect(await claimChannelPosts(deps, {})).toEqual([]);
    const [row] = await db.select().from(channelPosts).where(eq(channelPosts.gameId, id));
    expect(row!.state).toBe('removed');
    await hide(gm, id, false);
    const later = new Date(Date.now() + CHANNEL_REPOST_MS + 1000);
    expect(await claimChannelPosts(deps, {}, later)).toMatchObject([
      { gameId: id, action: 'send' },
    ]);
  });
});
