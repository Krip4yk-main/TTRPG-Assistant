import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { createApp } from '../../src/app.js';
import {
  gameMembers,
  games,
  gmBlacklist,
  hiddenProfileGames,
  publishedRatings,
  users,
} from '../../src/db/schema/index.js';
import { deleteAccount } from '../../src/users/users.service.js';
import { closeDeps, resetDb, testDeps } from '../helpers.js';
import { harness } from './fixtures.js';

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

const block = async (who: User, whom: User) => {
  const r = await call('post', `/api/me/blacklist/${whom.publicId}`, who.cookie);
  expect(r.status).toBe(201);
};
const unblock = async (who: User, whom: User) => {
  const r = await call('delete', `/api/me/blacklist/${whom.publicId}`, who.cookie);
  expect(r.status).toBe(204);
};
const search = (body: object, cookie?: string) => call('post', '/api/games/search', cookie, body);
const ids = (res: { body: { items: { id: number }[] } }) => res.body.items.map((i) => i.id);
const view = async (id: number, cookie?: string) => {
  const r = await call('get', `/api/games/${id}`, cookie);
  expect(r.status).toBe(200);
  return r.body;
};
const apply = async (gameId: number, p: User): Promise<number> => {
  const r = await call('post', `/api/games/${gameId}/applications`, p.cookie, {
    warningsAccepted: true,
    answers: [],
  });
  expect(r.status).toBe(201);
  return r.body.id;
};
const FIELDS = ['blockedGm', 'blockedPlayer'];
const fieldsOf = (body: object) => FIELDS.filter((f) => f in body);

describe('search hides games of GMs the viewer blocked', () => {
  it('only for the one who blocked; unblocking brings them back', async () => {
    const [gm, other] = [await userWithAge(30), await userWithAge(30)];
    const p = await userWithAge(25);
    const stranger = await userWithAge(25);
    const hidden = await createGame(gm.cookie, {}, true);
    const shown = await createGame(other.cookie, {}, true);
    await block(p, gm);
    expect(ids(await search({}, p.cookie))).toEqual([shown]);
    for (const c of [undefined, stranger.cookie, gm.cookie]) {
      expect(ids(await search({}, c)).sort()).toEqual([hidden, shown].sort());
    }
    await unblock(p, gm);
    expect(ids(await search({}, p.cookie)).sort()).toEqual([hidden, shown].sort());
  });

  it('the block has one direction: the blocked GM still sees games of the one who blocked', async () => {
    const [a, b] = [await userWithAge(30), await userWithAge(30)];
    const ga = await createGame(a.cookie, {}, true);
    const gb = await createGame(b.cookie, {}, true);
    await block(a, b);
    expect(ids(await search({}, a.cookie))).toEqual([ga]);
    expect(ids(await search({}, b.cookie)).sort()).toEqual([ga, gb].sort());
  });

  it('staff searching as a user: own blocks apply, other people blocks do not', async () => {
    const gm = await userWithAge(30);
    const staff = await userWithAge(30);
    const p = await userWithAge(25);
    await db.update(users).set({ role: 'admin' }).where(eq(users.id, staff.id));
    const id = await createGame(gm.cookie, {}, true);
    await block(p, gm);
    expect(ids(await search({}, staff.cookie))).toEqual([id]);
    await block(staff, gm);
    expect(ids(await search({}, staff.cookie))).toEqual([]);
  });

  it.each(['soonest', 'newest', 'gm_rating'])(
    'sort %s: pages are full, without gaps, duplicates or a false cursor',
    async (sort) => {
      const [blocked, other] = [await userWithAge(30), await userWithAge(30)];
      const p = await userWithAge(25);
      await db.insert(publishedRatings).values({
        userId: blocked.id,
        role: 'gm',
        overall: 4.5,
        overallUnits: 10,
        units: 10,
        criteria: {},
        lastRatingId: 1,
        publishedAt: new Date(),
      });
      const mine: number[] = [];
      for (let i = 0; i < 5; i++) {
        await createGame(blocked.cookie, {}, true);
        mine.push(await createGame(other.cookie, {}, true));
      }
      await createGame(blocked.cookie, {}, true);
      await block(p, blocked);
      const got: number[] = [];
      const sizes: number[] = [];
      let cursor: string | undefined;
      do {
        const r = await search({ sort, limit: 2, ...(cursor && { cursor }) }, p.cookie);
        expect(r.status).toBe(200);
        got.push(...ids(r));
        sizes.push(r.body.items.length);
        cursor = r.body.nextCursor ?? undefined;
      } while (cursor);
      expect(sizes).toEqual([2, 2, 1]);
      expect([...got].sort((a, b) => a - b)).toEqual(mine);
    },
    30_000,
  );

  it('blocking between two pages keeps the cursor valid', async () => {
    const [blocked, other] = [await userWithAge(30), await userWithAge(30)];
    const p = await userWithAge(25);
    const order: number[] = [];
    for (let i = 0; i < 3; i++) {
      order.push(await createGame(blocked.cookie, {}, true));
      order.push(await createGame(other.cookie, {}, true));
    }
    const first = await search({ limit: 1 }, p.cookie);
    expect(ids(first)).toEqual([order[0]]);
    await block(p, blocked);
    const rest = await search({ limit: 10, cursor: first.body.nextCursor }, p.cookie);
    expect(ids(rest)).toEqual([order[1], order[3], order[5]]);
    expect(rest.body.nextCursor).toBeNull();
  });

  it('a member keeps the game everywhere but search: own calendar, profile history, direct link', async () => {
    const gm = await userWithAge(30);
    const p = await userWithAge(25);
    const id = await createGame(gm.cookie, {}, true);
    const a = await apply(id, p);
    await call('post', `/api/applications/${a}/approve`, gm.cookie);
    await block(p, gm);
    expect(ids(await search({}, p.cookie))).toEqual([]);
    const mine = await call('get', '/api/me/applications', p.cookie);
    expect(mine.body.map((x: { game: { id: number } }) => x.game.id)).toEqual([id]);
    const own = await call('get', `/api/users/${p.publicId}`, p.cookie);
    expect(own.body.gamesAsPlayer.map((g: { id: number }) => g.id)).toEqual([id]);
    const v = await view(id, p.cookie);
    expect(v.viewer.relation).toBe('member');
    expect(v).toMatchObject({ blockedGm: true, address: expect.any(String) });
  });

  it('cards carry no warning fields', async () => {
    const gm = await userWithAge(30);
    const [p, bad] = [await userWithAge(25), await userWithAge(25)];
    const id = await createGame(gm.cookie, {}, true);
    await apply(id, bad);
    await block(p, bad);
    const r = await search({}, p.cookie);
    expect(ids(r)).toEqual([id]);
    expect(fieldsOf(r.body.items[0])).toEqual([]);
  });
});

describe('GET /api/games/:id — blockedGm and blockedPlayer', () => {
  it('blockedGm: only to the one who blocked; the blocked GM sees nothing', async () => {
    const gm = await userWithAge(30);
    const [p, other] = [await userWithAge(25), await userWithAge(25)];
    const id = await createGame(gm.cookie, {}, true);
    await block(p, gm);
    const v = await view(id, p.cookie);
    expect(v.blockedGm).toBe(true);
    expect(fieldsOf(v)).toEqual(['blockedGm']);
    for (const c of [undefined, other.cookie, gm.cookie]) {
      expect(fieldsOf(await view(id, c))).toEqual([]);
    }
  });

  it('blockedPlayer: the same for an applicant and a member, without any identity', async () => {
    const gm = await userWithAge(30);
    const [p, bad] = [await userWithAge(25), await userWithAge(25, 'Zzbadguy')];
    const id = await createGame(gm.cookie, {}, true);
    await block(p, bad);
    const before = await view(id, p.cookie);
    expect(fieldsOf(before)).toEqual([]);
    const a = await apply(id, bad);
    const pending = await view(id, p.cookie);
    expect(fieldsOf(pending)).toEqual(['blockedPlayer']);
    expect(pending.blockedPlayer).toBe(true);
    expect(JSON.stringify(pending)).not.toContain('Zzbadguy');
    expect(JSON.stringify(pending)).not.toContain(bad.publicId);
    await call('post', `/api/applications/${a}/approve`, gm.cookie);
    expect((await view(id, p.cookie)).blockedPlayer).toBe(true);
    // Рівно один ключ понад звичайну відповідь.
    const extra = Object.keys(pending).filter((k) => !(k in before));
    expect(extra).toEqual(['blockedPlayer']);
  });

  it('disappears after leaving, rejection, withdrawal, unblocking and deletion', async () => {
    const gm = await userWithAge(30);
    const [p, bad] = [await userWithAge(25), await userWithAge(25)];
    const id = await createGame(gm.cookie, {}, true);
    await block(p, bad);
    const shown = async () => 'blockedPlayer' in (await view(id, p.cookie));
    const a = await apply(id, bad);
    expect(await shown()).toBe(true);
    await call('post', `/api/applications/${a}/reject`, gm.cookie);
    expect(await shown()).toBe(false);
    await db.insert(gameMembers).values({ gameId: id, userId: bad.id });
    expect(await shown()).toBe(true);
    await call('post', `/api/games/${id}/leave`, bad.cookie, { noteForGm: 'Не встигаю більше' });
    expect(await shown()).toBe(false);
    await db.insert(gameMembers).values({ gameId: id, userId: bad.id });
    await unblock(p, bad);
    expect(await shown()).toBe(false);
    await block(p, bad);
    expect(await shown()).toBe(true);
    await deleteAccount(deps, bad.id);
    expect(await shown()).toBe(false);
  });

  it('not for the GM of the game, guests, other people, the blocked person himself', async () => {
    const gm = await userWithAge(30);
    const [p, bad, other] = [await userWithAge(25), await userWithAge(25), await userWithAge(25)];
    const staff = await userWithAge(30);
    await db.update(users).set({ role: 'owner' }).where(eq(users.id, staff.id));
    const id = await createGame(gm.cookie, {}, true);
    await apply(id, bad);
    for (const x of [p, gm]) await block(x, bad);
    for (const c of [undefined, gm.cookie, bad.cookie, other.cookie, staff.cookie]) {
      expect(fieldsOf(await view(id, c))).toEqual([]);
    }
    expect(fieldsOf(await view(id, p.cookie))).toEqual(['blockedPlayer']);
  });

  it('being blocked by the player gives the viewer nothing', async () => {
    const gm = await userWithAge(30);
    const [p, hater] = [await userWithAge(25), await userWithAge(25)];
    const id = await createGame(gm.cookie, {}, true);
    await apply(id, hater);
    await block(hater, p);
    await block(gm, p);
    expect(fieldsOf(await view(id, p.cookie))).toEqual([]);
  });

  it('a blocked GM is not a «blocked player»; a player from another game does not count', async () => {
    const gm = await userWithAge(30);
    const [p, bad] = [await userWithAge(25), await userWithAge(25)];
    const id = await createGame(gm.cookie, {}, true);
    const elsewhere = await createGame(gm.cookie, {}, true);
    await apply(elsewhere, bad);
    await block(p, gm);
    await block(p, bad);
    expect(fieldsOf(await view(id, p.cookie))).toEqual(['blockedGm']);
    expect(fieldsOf(await view(elsewhere, p.cookie)).sort()).toEqual(FIELDS);
  });

  it.each(['finished', 'cancelled'] as const)(
    'a %s game: nobody plays there, so no warning (history cannot be probed)',
    async (status) => {
      const gm = await userWithAge(30);
      const [p, bad] = [await userWithAge(25), await userWithAge(25)];
      const id = await createGame(gm.cookie, {}, true);
      await db.insert(gameMembers).values({ gameId: id, userId: bad.id });
      await block(p, bad);
      await db.update(games).set({ status }).where(eq(games.id, id));
      expect(fieldsOf(await view(id, p.cookie))).toEqual([]);
    },
  );

  it('a paused game still warns', async () => {
    const gm = await userWithAge(30);
    const [p, bad] = [await userWithAge(25), await userWithAge(25)];
    const id = await createGame(gm.cookie, {}, true);
    await db.insert(gameMembers).values({ gameId: id, userId: bad.id });
    await block(p, bad);
    await db.update(games).set({ status: 'paused' }).where(eq(games.id, id));
    expect(fieldsOf(await view(id, p.cookie))).toEqual(['blockedPlayer']);
  });

  it('a game the blocked person hid from the profile does not warn', async () => {
    const gm = await userWithAge(30);
    const [p, bad] = [await userWithAge(25), await userWithAge(25)];
    const id = await createGame(gm.cookie, {}, true);
    await db.insert(gameMembers).values({ gameId: id, userId: bad.id });
    await block(p, bad);
    await db.insert(hiddenProfileGames).values({ userId: bad.id, gameId: id });
    expect(fieldsOf(await view(id, p.cookie))).toEqual([]);
    // Схована кимось іншим — не рахується.
    await db.update(hiddenProfileGames).set({ userId: gm.id });
    expect(fieldsOf(await view(id, p.cookie))).toEqual(['blockedPlayer']);
  });

  it('an age-restricted view keeps exactly its keys', async () => {
    const gm = await userWithAge(30);
    const [young, bad] = [await userWithAge(16), await userWithAge(25)];
    const id = await createGame(gm.cookie, { ageRating: '18+' }, true);
    await apply(id, bad);
    await block(young, gm);
    await block(young, bad);
    expect(Object.keys(await view(id, young.cookie)).sort()).toEqual(
      ['ageRating', 'gm', 'id', 'restricted', 'title'].sort(),
    );
  });

  it('a draft stays 404', async () => {
    const gm = await userWithAge(30);
    const p = await userWithAge(25);
    const id = await createGame(gm.cookie);
    await block(p, gm);
    expect((await call('get', `/api/games/${id}`, p.cookie)).status).toBe(404);
  });

  it('the OG page does not depend on the viewer', async () => {
    const gm = await userWithAge(30);
    const p = await userWithAge(25);
    const id = await createGame(gm.cookie, {}, true);
    const before = await call('get', `/api/og/games/${id}`, p.cookie);
    await block(p, gm);
    const after = await call('get', `/api/og/games/${id}`, p.cookie);
    expect(before.status).toBe(200);
    expect([after.status, after.text]).toEqual([before.status, before.text]);
  });
});

describe('GET /api/users/:publicId — blockedByMe', () => {
  it('only the one who blocked sees it; nobody learns that he is blocked', async () => {
    const [a, b, c] = [await userWithAge(25), await userWithAge(25), await userWithAge(25)];
    const profile = async (whom: User, cookie?: string) =>
      (await call('get', `/api/users/${whom.publicId}`, cookie)).body;
    const clean = await profile(a, b.cookie);
    await block(a, b);
    expect((await profile(b, a.cookie)).blockedByMe).toBe(true);
    for (const body of [
      await profile(b),
      await profile(b, b.cookie),
      await profile(b, c.cookie),
      await profile(a, a.cookie),
    ]) {
      expect(body).not.toHaveProperty('blockedByMe');
    }
    // Заблокований бачить профіль того, хто заблокував, точно так само.
    expect(await profile(a, b.cookie)).toEqual(clean);
    await unblock(a, b);
    expect(await profile(b, a.cookie)).not.toHaveProperty('blockedByMe');
  });

  it('a deleted profile keeps its bare shape', async () => {
    const [a, b] = [await userWithAge(25), await userWithAge(25)];
    await block(a, b);
    await deleteAccount(deps, b.id);
    const r = await call('get', `/api/users/${b.publicId}`, a.cookie);
    expect(Object.keys(r.body).sort()).toEqual(['publicId', 'ratings', 'status']);
    expect(await db.select().from(gmBlacklist)).toHaveLength(1);
  });
});
