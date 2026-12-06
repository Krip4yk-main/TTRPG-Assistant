import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { eq } from 'drizzle-orm';
import { createApp } from '../../src/app.js';
import { createSession } from '../../src/auth/session.service.js';
import {
  events,
  gameMembers,
  gameSystems,
  games as games_,
  hiddenProfileGames,
  ratings,
} from '../../src/db/schema/index.js';
import { maybePublish } from '../../src/ratings/ratings.service.js';
import { ratingFixtures } from '../ratings/fixtures.js';
import { closeDeps, createUser, resetDb, testDeps } from '../helpers.js';
import { harness } from '../games/fixtures.js';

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
const call = (method: 'get' | 'patch', path: string, cookie: string, body?: object) =>
  request(app)[method](path).set('Cookie', cookie).set('X-CSRF-Token', 't').send(body);

async function systemIds(n: number): Promise<number[]> {
  const rows = await db.select({ id: gameSystems.id }).from(gameSystems).limit(n);
  return rows.map((r) => r.id);
}

describe('profiles', () => {
  it('hidden city is absent in public JSON but present in own profile', async () => {
    const u = await createUser(db, { nickname: 'Hero' });
    const cookie = await login(u.id);
    const patch = await call('patch', '/api/me/profile', cookie, {
      bio: 'Hi',
      city: 'Lviv',
      privacy: { city: false },
    });
    expect(patch.status).toBe(200);
    const own = await call('get', '/api/me/profile', cookie);
    expect(own.body.city).toBe('Lviv');
    expect(own.body.privacy.city).toBe(false);
    const pub = await request(app).get(`/api/users/${u.publicId}`);
    expect(pub.status).toBe(200);
    expect('city' in pub.body).toBe(false);
    expect(pub.body.bio).toBe('Hi');
    expect(pub.body.nickname).toBe('Hero');
    expect(pub.body.gamesAsGm).toEqual([]);
    expect(pub.body.gamesAsPlayer).toEqual([]);
  });

  it('favorite systems and other fields are visible by default', async () => {
    const u = await createUser(db, { nickname: 'Hero' });
    const ids = await systemIds(2);
    await call('patch', '/api/me/profile', await login(u.id), {
      favoriteSystemIds: ids,
      preferredFormats: ['online'],
      experience: 'veteran',
    });
    const pub = (await request(app).get(`/api/users/${u.publicId}`)).body;
    expect(pub.favoriteSystemIds).toEqual(ids);
    expect(pub.preferredFormats).toEqual(['online']);
    expect(pub.experience).toBe('veteran');
  });

  it('hiding favoriteSystems removes the key; privacy merges across patches', async () => {
    const u = await createUser(db, { nickname: 'Hero' });
    const cookie = await login(u.id);
    await call('patch', '/api/me/profile', cookie, { privacy: { favoriteSystems: false } });
    await call('patch', '/api/me/profile', cookie, { privacy: { experience: false } });
    const pub = (await request(app).get(`/api/users/${u.publicId}`)).body;
    expect('favoriteSystemIds' in pub).toBe(false);
    expect('experience' in pub).toBe(false);
    expect(pub.preferredFormats).toEqual([]);
  });

  it('deleted user exposes only publicId and status', async () => {
    const u = await createUser(db, { status: 'deleted' });
    const res = await request(app).get(`/api/users/${u.publicId}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      publicId: u.publicId,
      status: 'deleted',
      ratings: { gm: null, playerFromGm: null, playerFromPlayer: null },
    });
  });

  it('unknown publicId is 404', async () => {
    const res = await request(app).get('/api/users/doesnotexist');
    expect(res.status).toBe(404);
  });

  it('validates input: unknown/inactive system, >10 systems, long bio', async () => {
    const u = await createUser(db, { nickname: 'Hero' });
    const cookie = await login(u.id);
    const bad = async (body: object) =>
      (await call('patch', '/api/me/profile', cookie, body)).status;
    expect(await bad({ favoriteSystemIds: [999999] })).toBe(400);
    expect(await bad({ favoriteSystemIds: Array.from({ length: 11 }, (_, i) => i + 1) })).toBe(400);
    expect(await bad({ bio: 'x'.repeat(1001) })).toBe(400);
    expect(await bad({ city: 'x'.repeat(81) })).toBe(400);
    expect(await bad({ privacy: { bogus: true } })).toBe(400);
    const [id] = await systemIds(1);
    await db.update(gameSystems).set({ isActive: false }).where(eq(gameSystems.id, id!));
    try {
      expect(await bad({ favoriteSystemIds: [id!] })).toBe(400);
    } finally {
      await db.update(gameSystems).set({ isActive: true }).where(eq(gameSystems.id, id!));
    }
  });

  it('a favourite system disabled later stays valid; adding a new inactive one → 400', async () => {
    const u = await createUser(db, { nickname: 'Fan' });
    const cookie = await login(u.id);
    const [a, b, c] = await systemIds(3);
    expect(
      (await call('patch', '/api/me/profile', cookie, { favoriteSystemIds: [a!, b!] })).status,
    ).toBe(200);
    await db.update(gameSystems).set({ isActive: false }).where(eq(gameSystems.id, a!));
    await db.update(gameSystems).set({ isActive: false }).where(eq(gameSystems.id, c!));
    try {
      const same = await call('patch', '/api/me/profile', cookie, {
        favoriteSystemIds: [a!, b!],
        bio: 'still here',
      });
      expect(same.status).toBe(200);
      expect(same.body.favoriteSystemIds).toEqual([a!, b!]);
      const dropB = await call('patch', '/api/me/profile', cookie, { favoriteSystemIds: [a!] });
      expect(dropB.status).toBe(200);
      const addC = await call('patch', '/api/me/profile', cookie, { favoriteSystemIds: [a!, c!] });
      expect(addC.status).toBe(400);
      expect(addC.body.error.details).toEqual({ reason: 'UNKNOWN_SYSTEM' });
    } finally {
      await db.update(gameSystems).set({ isActive: true });
    }
  });

  it('requires auth; pending users cannot PATCH', async () => {
    expect((await request(app).get('/api/me/profile')).status).toBe(401);
    const p = await createUser(db, { status: 'pending' });
    const res = await call('patch', '/api/me/profile', await login(p.id), { bio: 'x' });
    expect(res.status).toBe(403);
  });

  it('returns defaults for a user without profile row', async () => {
    const u = await createUser(db, { nickname: 'Hero' });
    const res = await call('get', '/api/me/profile', await login(u.id));
    expect(res.body).toEqual({
      bio: null,
      city: null,
      favoriteSystemIds: [],
      preferredFormats: [],
      experience: null,
      welcomesNewcomers: false,
      privacy: {
        bio: true,
        city: true,
        favoriteSystems: true,
        preferredFormats: true,
        experience: true,
      },
    });
  });
});

describe('profile audit', () => {
  it('profile.updated lists only the fields actually sent', async () => {
    const u = await createUser(db, { nickname: 'Hero' });
    await call('patch', '/api/me/profile', await login(u.id), { experience: 'veteran' });
    const [e] = await db.select().from(events).where(eq(events.type, 'profile.updated'));
    expect(e!.payload).toEqual({ fields: ['experience'] });
  });
});

describe('profile games', () => {
  const games = harness(deps, app);

  it('gamesAsGm has published games as GameCardDto, not drafts; members see gamesAsPlayer', async () => {
    const gm = await games.userWithAge(30, 'Master');
    const player = await games.userWithAge(25, 'Player');
    await games.createGame(gm.cookie, { title: 'Чернетка' });
    const pubId = await games.createGame(gm.cookie, { title: 'Відкрита' }, true);
    await db.insert(gameMembers).values({ gameId: pubId, userId: player.id });

    const gmProfile = (await request(app).get(`/api/users/${gm.publicId}`)).body;
    expect(gmProfile.gamesAsGm).toHaveLength(1);
    expect(gmProfile.gamesAsPlayer).toEqual([]);
    const card = gmProfile.gamesAsGm[0];
    expect(card).toMatchObject({
      id: pubId,
      title: 'Відкрита',
      status: 'recruiting',
      gm: { publicId: gm.publicId, nickname: 'Master', avatarUrl: null },
      format: 'online',
      kind: 'campaign',
      maxPlayers: 5,
      freeSlots: 4,
      priceUah: null,
      ageRating: 'none',
      language: 'uk',
    });
    expect(card.system).toEqual({ id: expect.any(Number), name: expect.any(String) });
    expect(card.nextSessionAt).toEqual(expect.any(String));
    expect('address' in card).toBe(false);
    expect('description' in card).toBe(false);

    const playerProfile = (await request(app).get(`/api/users/${player.publicId}`)).body;
    expect(playerProfile.gamesAsPlayer.map((g: { id: number }) => g.id)).toEqual([pubId]);
  });

  it('published cancelled games are listed with their status; unpublished cancelled stay private', async () => {
    const gm = await games.userWithAge(30, 'Master');
    const player = await games.userWithAge(25, 'Player');
    const cancelledPub = await games.createGame(gm.cookie, { title: 'Скасована' }, true);
    await db.insert(gameMembers).values({ gameId: cancelledPub, userId: player.id });
    expect((await games.call('post', `/api/games/${cancelledPub}/cancel`, gm.cookie)).status).toBe(
      200,
    );
    const cancelledDraft = await games.createGame(gm.cookie, { title: 'Скасована чернетка' });
    await db.insert(gameMembers).values({ gameId: cancelledDraft, userId: player.id });
    expect(
      (await games.call('post', `/api/games/${cancelledDraft}/cancel`, gm.cookie)).status,
    ).toBe(200);

    const gmProfile = (await request(app).get(`/api/users/${gm.publicId}`)).body;
    expect(gmProfile.gamesAsGm).toEqual([
      expect.objectContaining({ id: cancelledPub, status: 'cancelled' }),
    ]);
    const playerProfile = (await request(app).get(`/api/users/${player.publicId}`)).body;
    expect(playerProfile.gamesAsPlayer).toEqual([
      expect.objectContaining({ id: cancelledPub, status: 'cancelled' }),
    ]);
    // Сам майстер теж не бачить скасованої чернетки у своєму публічному профілі (R9).
    const own = (await request(app).get(`/api/users/${gm.publicId}`).set('Cookie', gm.cookie)).body;
    expect(own.gamesAsGm.map((g: { id: number }) => g.id)).toEqual([cancelledPub]);
  });

  it('18+ game on a public profile is restricted for a guest', async () => {
    const gm = await games.userWithAge(30);
    await games.createGame(gm.cookie, { ageRating: '18+' }, true);
    const guest = (await request(app).get(`/api/users/${gm.publicId}`)).body;
    expect(Object.keys(guest.gamesAsGm[0]).sort()).toEqual([
      'ageRating',
      'gm',
      'id',
      'restricted',
      'title',
    ]);
    const adult = await games.userWithAge(20);
    const seen = (await request(app).get(`/api/users/${gm.publicId}`).set('Cookie', adult.cookie))
      .body;
    expect(seen.gamesAsGm[0].restricted).toBeUndefined();
  });
});

describe('profile ratings (Review Focus 5)', () => {
  const fx = ratingFixtures(db);

  /** `n` оцінювачів, кожен в окремій грі майстра → `n` одиниць ролі `role`. */
  async function rated(ratee: number, gmOf: number, n: number, role: 'gm' | 'player_from_gm') {
    const raters = [];
    for (let i = 0; i < n; i++) {
      const r = await createUser(db, { nickname: `Rater-${role}-${i}` });
      const g = await fx.game(gmOf);
      await db.insert(ratings).values({
        raterId: role === 'gm' ? r.id : gmOf,
        rateeId: ratee,
        gameId: g,
        kind: 'final',
        role,
        overall: i % 2 ? 5 : 4,
        criteria: role === 'gm' ? { preparation: 5, safety: i < 4 ? 2 : undefined } : null,
        comment: `секрет-${i}`,
      });
      raters.push(r);
    }
    await db.transaction((tx) => maybePublish(tx, ratee, role));
    return raters;
  }

  it('shows published GM rating with criteria ≥5 units; nothing below 5; no raw fields', async () => {
    const gm = await createUser(db, { nickname: 'Gm' });
    const player = await createUser(db, { nickname: 'Player' });
    const raters = await rated(gm.id, gm.id, 5, 'gm');
    // Лише 4 одиниці «від майстрів» — `null`, а не «4.5 (4)».
    const otherGm = await createUser(db);
    await rated(player.id, otherGm.id, 4, 'player_from_gm');

    const res = await request(app).get(`/api/users/${gm.publicId}`);
    expect(res.status).toBe(200);
    expect(res.body.ratings).toEqual({
      gm: { overall: 4.4, units: 5, criteria: { preparation: 5 } },
      playerFromGm: null,
      playerFromPlayer: null,
    });
    // Картки ігор у профілі несуть загальний рейтинг майстра.
    expect(res.body.gamesAsGm.length).toBe(5);
    for (const card of res.body.gamesAsGm) expect(card.gmRating).toBe(4.4);
    const json = JSON.stringify(res.body);
    for (const leak of ['raterId', 'comment', 'секрет', 'createdAt', 'lastRatingId', 'Rater']) {
      expect(json).not.toContain(leak);
    }
    for (const r of raters) expect(json).not.toContain(r.publicId);

    const p = await request(app).get(`/api/users/${player.publicId}`);
    expect(p.body.ratings).toEqual({ gm: null, playerFromGm: null, playerFromPlayer: null });
  });
});

describe('hidden profile games (План 30)', () => {
  const games = harness(deps, app);
  const hide = (cookie: string, gameId: number | string, method: 'put' | 'delete' = 'put') =>
    request(app)
      [method](`/api/me/history/${gameId}/hidden`)
      .set('Cookie', cookie)
      .set('X-CSRF-Token', 't');
  const profile = async (publicId: string, cookie?: string) => {
    const r = request(app).get(`/api/users/${publicId}`);
    return (await (cookie ? r.set('Cookie', cookie) : r)).body as ProfileGames;
  };
  type ProfileGames = {
    gamesAsGm: { id: number }[];
    gamesAsPlayer: { id: number }[];
    hiddenGameIds?: number[];
  };
  const ids = (l: { id: number }[]) => l.map((g) => g.id);

  async function setup() {
    const gm = await games.userWithAge(30, 'Master');
    const player = await games.userWithAge(25, 'Player');
    const other = await games.userWithAge(25, 'Other');
    const gameId = await games.createGame(gm.cookie, { title: 'Таємна' }, true);
    await db.insert(gameMembers).values({ gameId, userId: player.id });
    return { gm, player, other, gameId };
  }

  it('hiding is idempotent (204), per user, and stays out of other viewers/guest profiles', async () => {
    const { gm, player, other, gameId } = await setup();
    expect((await hide(player.cookie, gameId)).status).toBe(204);
    expect((await hide(player.cookie, gameId)).status).toBe(204);
    // Гість і сторонній: гра зникла з профілю гравця, але лишилась у профілі майстра (per user).
    for (const cookie of [undefined, other.cookie]) {
      const p = await profile(player.publicId, cookie);
      expect(p.gamesAsPlayer).toEqual([]);
      expect('hiddenGameIds' in p).toBe(false);
      expect(JSON.stringify(p)).not.toContain('Таємна');
      expect(ids((await profile(gm.publicId, cookie)).gamesAsGm)).toEqual([gameId]);
    }
    // Власник бачить гру й перелік схованих.
    const own = await profile(player.publicId, player.cookie);
    expect(ids(own.gamesAsPlayer)).toEqual([gameId]);
    expect(own.hiddenGameIds).toEqual([gameId]);
    // Майстер не зачеплений: у нього (як у власника) поле є, але порожнє.
    expect('hiddenGameIds' in (await profile(gm.publicId, gm.cookie))).toBe(true);
    expect((await profile(gm.publicId, gm.cookie)).hiddenGameIds).toEqual([]);
    // Сама гра не змінилась.
    expect((await request(app).get(`/api/games/${gameId}`)).status).toBe(200);
  });

  it('gm can hide a game they run; DELETE shows it again (idempotent)', async () => {
    const { gm, gameId } = await setup();
    await hide(gm.cookie, gameId);
    expect((await profile(gm.publicId)).gamesAsGm).toEqual([]);
    expect((await hide(gm.cookie, gameId, 'delete')).status).toBe(204);
    expect((await hide(gm.cookie, gameId, 'delete')).status).toBe(204);
    expect(ids((await profile(gm.publicId)).gamesAsGm)).toEqual([gameId]);
  });

  it('staff (moderator/admin/owner) see hidden games and the list; plain users do not', async () => {
    const { player, other, gameId } = await setup();
    await hide(player.cookie, gameId);
    for (const role of ['moderator', 'admin', 'owner'] as const) {
      const staff = await createUser(db, { role, birthDate: '1990-01-01' });
      const p = await profile(player.publicId, await login(staff.id));
      expect(ids(p.gamesAsPlayer)).toEqual([gameId]);
      expect(p.hiddenGameIds).toEqual([gameId]);
    }
    expect('hiddenGameIds' in (await profile(player.publicId, other.cookie))).toBe(false);
  });

  it('404 for a game not in the user history, drafts, unknown ids; 401 for guest', async () => {
    const { gm, other, gameId } = await setup();
    expect((await hide(other.cookie, gameId)).status).toBe(404);
    const draft = await games.createGame(gm.cookie, { title: 'Чернетка' });
    expect((await hide(gm.cookie, draft)).status).toBe(404);
    expect((await hide(gm.cookie, 999999)).status).toBe(404);
    expect((await hide(gm.cookie, 'abc')).status).toBe(404);
    expect((await hide(other.cookie, gameId, 'delete')).status).toBe(404);
    const guest = await request(app)
      .put(`/api/me/history/${gameId}/hidden`)
      .set('Cookie', 'nri_csrf=t')
      .set('X-CSRF-Token', 't');
    expect(guest.status).toBe(401);
  });

  it('a former member (left) can hide too; hidden rows vanish with the game', async () => {
    const { player, gameId } = await setup();
    await db
      .update(gameMembers)
      .set({ leftAt: new Date(), leftReason: 'left' })
      .where(eq(gameMembers.userId, player.id));
    expect((await hide(player.cookie, gameId)).status).toBe(204);
    await db.delete(games_).where(eq(games_.id, gameId));
    expect(await db.select().from(hiddenProfileGames)).toEqual([]);
  });

  it('ratings aggregates are unaffected and the SEO head leaks no games', async () => {
    const { player, gameId } = await setup();
    const before = (await profile(player.publicId)) as unknown as { ratings: unknown };
    await hide(player.cookie, gameId);
    const after = (await profile(player.publicId)) as unknown as { ratings: unknown };
    expect(after.ratings).toEqual(before.ratings);
    const og = await request(app).get(`/users/${player.publicId}`);
    expect(og.text).not.toContain('Таємна');
  });
});
