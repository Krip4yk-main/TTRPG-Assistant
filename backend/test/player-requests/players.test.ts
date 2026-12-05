import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { and, eq, ne } from 'drizzle-orm';
import { INVITES_PER_DAY } from '@nri/shared';
import { createApp } from '../../src/app.js';
import {
  availabilitySlots,
  gameApplications,
  gameBans,
  gameInvites,
  gameMembers,
  games,
  gameSystems,
  gmBlacklist,
  notifications,
  playerRequests,
  textAlerts,
  users,
} from '../../src/db/schema/index.js';
import { eraseAccount } from '../../src/users/users.service.js';
import { closeDeps, resetDb, testDeps } from '../helpers.js';
import { harness } from '../games/fixtures.js';

const deps = await testDeps();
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

const WISH = {
  systemIds: [] as number[],
  genreIds: [] as number[],
  format: null as 'online' | 'offline' | null,
  city: null as string | null,
  kind: null,
  language: null,
  freeOnly: false,
  about: '',
};
const look = (u: User, patch: object = {}) =>
  call('put', '/api/me/looking', u.cookie, { ...WISH, ...patch });
const list = async (gm: User, gameId?: number) =>
  call('get', `/api/players${gameId ? `?gameId=${gameId}` : ''}`, gm.cookie);
const nicks = async (gm: User, gameId?: number) =>
  (await list(gm, gameId)).body.players.map(
    (p: { player: { nickname: string } }) => p.player.nickname,
  );
const invite = (gm: User, p: User, gameId: number) =>
  call('post', `/api/players/${p.publicId}/invite`, gm.cookie, { gameId });

describe('my request', () => {
  it('saved, renewed, paused, removed; city only offline; unknown catalog ids — 400', async () => {
    const u = await userWithAge(25);
    const get = async () => (await call('get', '/api/me/looking', u.cookie)).body;
    expect(await get()).toEqual({ request: null, status: 'none', expiresAt: null, invites: [] });
    const saved = await look(u, { format: 'offline', city: ' Київ ', about: ' Хочу пригод ' });
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({
      status: 'active',
      request: { city: 'Київ', about: 'Хочу пригод' },
    });
    expect((await look(u, { format: 'online', city: 'Київ' })).body.request.city).toBeNull();
    expect((await call('post', '/api/me/looking/pause', u.cookie)).body.status).toBe('paused');
    expect((await look(u)).body.status).toBe('active');
    await db.update(playerRequests).set({ expiresAt: new Date(Date.now() - 1000) });
    expect((await get()).status).toBe('expired');
    expect((await look(u, { systemIds: [999999] })).status).toBe(400);
    expect((await look(u, { excludeSystemIds: [999999] })).status).toBe(400);
    expect((await look(u, { excludeGenreIds: [999999] })).status).toBe(400);
    expect((await look(u, { about: 'а'.repeat(501) })).status).toBe(400);
    expect((await call('delete', '/api/me/looking', u.cookie)).body.status).toBe('none');
    expect((await call('get', '/api/me/looking')).status).toBe(401);
  });
});

describe('the list', () => {
  it('only a GM with an open game; own games only; not for guests', async () => {
    const gm = await userWithAge(30, 'Майстер');
    const other = await userWithAge(30, 'Інший');
    const p = await userWithAge(25, 'Гравець');
    await look(p);
    const noGame = { games: [], gameId: null, players: [], invitesLeft: 0 };
    expect((await list(gm)).body).toEqual(noGame);
    await createGame(gm.cookie, {}, false);
    expect((await list(gm)).body).toEqual(noGame);
    const id = await createGame(gm.cookie, {}, true);
    const foreign = await createGame(other.cookie, {}, true);
    expect((await list(gm)).body).toMatchObject({ gameId: id, invitesLeft: INVITES_PER_DAY });
    expect((await list(gm, foreign)).status).toBe(404);
    expect((await call('get', '/api/players')).status).toBe(401);
  });

  it('who is not there: paused, expired, banned, deleted, blocked, member, applicant, too young', async () => {
    const gm = await userWithAge(30, 'Майстер');
    const id = await createGame(gm.cookie, { ageRating: '16+' }, true);
    const names = [
      'Є',
      'Пауза',
      'Строк',
      'Бан',
      'Видалений',
      'Заблокував',
      'Заблокований',
      'Учасник',
      'Заявник',
      'Вигнаний',
    ];
    const p = new Map<string, User>();
    for (const n of names) {
      const u = await userWithAge(25, `${n}_x`);
      p.set(n, u);
      await look(u);
    }
    const young = await userWithAge(15, 'Юний');
    await look(young);
    const of = (n: string) => p.get(n)!;
    await call('post', '/api/me/looking/pause', of('Пауза').cookie);
    await db
      .update(playerRequests)
      .set({ expiresAt: new Date(0) })
      .where(eq(playerRequests.userId, of('Строк').id));
    await db
      .update(users)
      .set({ isBanned: true })
      .where(eq(users.id, of('Бан').id));
    await db
      .update(users)
      .set({ status: 'deleted' })
      .where(eq(users.id, of('Видалений').id));
    await db.insert(gmBlacklist).values([
      { gmUserId: of('Заблокував').id, userId: gm.id },
      { gmUserId: gm.id, userId: of('Заблокований').id },
    ]);
    await db
      .insert(gameMembers)
      .values({ gameId: id, userId: of('Учасник').id, joinedAt: new Date() });
    await db.insert(gameApplications).values({
      gameId: id,
      userId: of('Заявник').id,
      answers: [],
      constraints: [],
      warningsAcceptedAt: new Date(),
    });
    await db.insert(gameBans).values({ gameId: id, userId: of('Вигнаний').id });
    expect(await nicks(gm)).toEqual(['Є_x']);
    // І запросити таких теж не можна — без подробиць.
    for (const n of names.slice(1)) {
      const r = await invite(gm, of(n), id);
      expect([r.status, r.body.error.code], n).toEqual([403, 'INVITE_NOT_ALLOWED']);
    }
    expect((await invite(gm, young, id)).status).toBe(403);
  });

  it('matches: best first; time from the calendar without details; city hidden under 18', async () => {
    const gm = await userWithAge(30, 'Майстер');
    const id = await createGame(
      gm.cookie,
      { city: 'Київ', format: 'offline', platform: null },
      true,
    );
    const [game] = await db.select().from(games).where(eq(games.id, id));
    const [sys] = await db.select().from(gameSystems).where(eq(gameSystems.id, game!.systemId!));
    const best = await userWithAge(25, 'Найкращий');
    const any = await userWithAge(25, 'Байдуже');
    const wrong = await userWithAge(25, 'Онлайн');
    const teen = await userWithAge(16, 'Підліток');
    await look(best, { systemIds: [sys!.id], format: 'offline', city: 'київ' });
    await look(any);
    await look(wrong, { format: 'online' });
    await look(teen, { format: 'offline', city: 'Львів' });
    for (let weekday = 0; weekday < 7; weekday++) {
      await db
        .insert(availabilitySlots)
        .values({ userId: best.id, weekday, startMin: 0, endMin: 1440 });
    }
    const { players } = (await list(gm)).body;
    expect(players.map((x: { player: { nickname: string } }) => x.player.nickname)).toEqual([
      'Найкращий',
      'Підліток',
      'Байдуже',
      'Онлайн',
    ]);
    expect(players[0].match).toMatchObject({
      system: true,
      format: true,
      time: 'yes',
      genre: null,
    });
    expect(players[0].city).toBe('київ');
    expect(players[1].city).toBeNull();
    // Збіг — за форматом, а не за схованим містом.
    expect(players[1].match.format).toBe(true);
    expect(players[2].match).toMatchObject({ system: null, format: null, time: 'unknown' });
    expect(players[3].match.format).toBe(false);
    expect(JSON.stringify(players)).not.toContain('birth');
  });

  it('«не хочу грати в…»: виключена система чи жанр — розбіжність; лише «не хочу» — байдуже', async () => {
    const gm = await userWithAge(30, 'Майстер');
    const id = await createGame(gm.cookie, {}, true);
    const [game] = await db.select().from(games).where(eq(games.id, id));
    const [other] = await db
      .select({ id: gameSystems.id })
      .from(gameSystems)
      .where(ne(gameSystems.id, game!.systemId!))
      .limit(1);
    const no = await userWithAge(25, 'НеХоче');
    const fine = await userWithAge(25, 'Нормально');
    const saved = await look(no, {
      excludeSystemIds: [game!.systemId!],
      excludeGenreIds: [game!.genreId],
    });
    expect(saved.body.request).toMatchObject({
      excludeSystemIds: [game!.systemId!],
      excludeGenreIds: [game!.genreId],
    });
    await look(fine, { excludeSystemIds: [other!.id] });
    const { players } = (await list(gm)).body;
    expect(players.map((x: { player: { nickname: string } }) => x.player.nickname)).toEqual([
      'Нормально',
      'НеХоче',
    ]);
    expect(players[0].match).toMatchObject({ system: null, genre: null });
    expect(players[1].match).toMatchObject({ system: false, genre: false });
    expect(players[1].excludeSystemIds).toEqual([game!.systemId!]);
    // Старий клієнт без нових полів — порожні списки.
    const old = await userWithAge(25, 'Старий');
    const res = await look(old);
    expect(res.body.request).toMatchObject({ excludeSystemIds: [], excludeGenreIds: [] });
  });
});

describe('invites', () => {
  async function ready() {
    const gm = await userWithAge(30, 'Майстер');
    const id = await createGame(gm.cookie, {}, true);
    const p = await userWithAge(25, 'Гравець');
    await look(p);
    return { gm, id, p };
  }

  it('one per game and person; a notification; declined stays declined', async () => {
    const { gm, id, p } = await ready();
    const twice = await Promise.all([invite(gm, p, id), invite(gm, p, id)]);
    expect(twice.map((r) => r.status).sort()).toEqual([204, 409]);
    const [n] = await db.select().from(notifications).where(eq(notifications.type, 'game.invited'));
    expect(n).toMatchObject({ userId: p.id, category: 'applications', payload: { gameId: id } });
    expect(n!.payload.actor!.nickname).toBe('Майстер');
    const mine = (await call('get', '/api/me/looking', p.cookie)).body.invites;
    expect(mine).toMatchObject([{ gameId: id, status: 'pending', open: true }]);
    expect((await list(gm)).body.players[0].invite).toBe('pending');
    expect((await list(gm)).body.invitesLeft).toBe(INVITES_PER_DAY - 1);

    const path = `/api/games/${id}/invite`;
    expect((await call('get', path, p.cookie)).body).toEqual({ invite: 'pending' });
    expect((await call('delete', path, gm.cookie)).status).toBe(404);
    expect((await call('delete', path, p.cookie)).body).toEqual({ invite: 'declined' });
    expect((await call('delete', path, p.cookie)).status).toBe(404);
    expect((await invite(gm, p, id)).body.error.code).toBe('INVITE_EXISTS');
  });

  it('applying accepts it and marks the application; the GM still decides', async () => {
    const { gm, id, p } = await ready();
    await invite(gm, p, id);
    const a = await call('post', `/api/games/${id}/applications`, p.cookie, {
      warningsAccepted: true,
      answers: [],
    });
    expect(a.status).toBe(201);
    const [row] = await db.select().from(gameInvites);
    expect(row).toMatchObject({ status: 'accepted' });
    const seen = (await call('get', `/api/games/${id}/applications`, gm.cookie)).body;
    expect(seen).toMatchObject([{ status: 'pending', invited: true }]);
    const stranger = await userWithAge(25, 'Сам');
    await call('post', `/api/games/${id}/applications`, stranger.cookie, {
      warningsAccepted: true,
      answers: [],
    });
    const [, other] = (await call('get', `/api/games/${id}/applications`, gm.cookie)).body;
    expect(other).not.toHaveProperty('invited');
  });

  it('a dead game invites nobody; a declined one later applied is not «invited»; blocked — closed', async () => {
    const { gm, id, p } = await ready();
    await db.update(games).set({ deadAt: new Date() }).where(eq(games.id, id));
    expect((await invite(gm, p, id)).body.error.code).toBe('APPLICATION_CLOSED');
    await db.update(games).set({ deadAt: null }).where(eq(games.id, id));
    await invite(gm, p, id);
    await call('delete', `/api/games/${id}/invite`, p.cookie);
    await call('post', `/api/games/${id}/applications`, p.cookie, {
      warningsAccepted: true,
      answers: [],
    });
    const [row] = (await call('get', `/api/games/${id}/applications`, gm.cookie)).body;
    expect(row).not.toHaveProperty('invited');
    const mine = async () => (await call('get', '/api/me/looking', p.cookie)).body.invites[0];
    expect((await mine()).open).toBe(true);
    await db.insert(gmBlacklist).values({ gmUserId: gm.id, userId: p.id });
    expect((await mine()).open).toBe(false);
  });

  it('a GM with an open game may complain about a listed player; a suspicious text raises an alert', async () => {
    const { gm, p } = await ready();
    const body = { targetUserId: p.publicId, reason: 'other' };
    const other = await userWithAge(30, 'Без_ігор');
    expect((await call('post', '/api/complaints', other.cookie, body)).status).toBe(403);
    expect((await call('post', '/api/complaints', gm.cookie, body)).status).toBe(201);
    await look(p, { about: 'ищу игру, хочу поиграть с хорошими людьми, пишите мне в личку' });
    const alerts = await db.select().from(textAlerts);
    expect(alerts.map((a) => a.field)).toEqual(['looking']);
    await call('delete', '/api/me/looking', p.cookie);
    const [gone] = await db.select().from(textAlerts);
    expect(gone!.supersededAt).not.toBeNull();
  });

  it('a foreign game, a closed one, the daily limit', async () => {
    const { gm, id, p } = await ready();
    const other = await userWithAge(30, 'Інший');
    const foreign = await createGame(other.cookie, {}, true);
    expect((await invite(gm, p, foreign)).status).toBe(404);
    await db.update(games).set({ status: 'finished' }).where(eq(games.id, id));
    expect((await invite(gm, p, id)).body.error.code).toBe('APPLICATION_CLOSED');
    await db.update(games).set({ status: 'recruiting' }).where(eq(games.id, id));
    const many = await userWithAge(25, 'Хтось');
    const ids: number[] = [];
    for (let i = 0; i < INVITES_PER_DAY; i++) ids.push(await createGame(gm.cookie, {}, false));
    await db.insert(gameInvites).values(ids.map((gameId) => ({ gameId, userId: many.id })));
    const limited = await invite(gm, p, id);
    expect([limited.status, limited.body.error.code]).toEqual([429, 'INVITE_LIMIT']);
    await db.update(gameInvites).set({ createdAt: new Date(Date.now() - 25 * 3_600_000) });
    expect((await invite(gm, p, id)).status).toBe(204);
  });

  it('an invited person may complain about the GM; erasing removes the request and invites', async () => {
    const { gm, id, p } = await ready();
    const body = { targetUserId: gm.publicId, reason: 'other' };
    expect((await call('post', '/api/complaints', p.cookie, body)).status).toBe(403);
    await invite(gm, p, id);
    expect((await call('post', '/api/complaints', p.cookie, body)).status).toBe(201);
    await eraseAccount(deps, p.id);
    expect(await db.select().from(playerRequests)).toEqual([]);
    expect(
      await db
        .select()
        .from(gameInvites)
        .where(and(eq(gameInvites.userId, p.id))),
    ).toEqual([]);
  });
});
