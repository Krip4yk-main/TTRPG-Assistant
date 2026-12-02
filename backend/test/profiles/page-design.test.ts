import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { createApp } from '../../src/app.js';
import { games, users } from '../../src/db/schema/index.js';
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

describe('profile design', () => {
  it('shown to everyone when chosen; off, unknown to the role, banned, deleted — not', async () => {
    const u = await userWithAge(25, 'Власник');
    const v = await userWithAge(25, 'Глядач');
    const design = async (cookie?: string) =>
      (await call('get', `/api/users/${u.publicId}`, cookie)).body.design;
    // Дизайн не обирали — сторінка лишається в дизайні глядача.
    expect(await design(v.cookie)).toBeUndefined();
    expect((await call('patch', '/api/me/theme', u.cookie, { theme: 'dungeon' })).status).toBe(200);
    expect(await design(v.cookie)).toBe('dungeon');
    expect(await design()).toBe('dungeon');

    const off = await call('patch', '/api/me/ui-prefs', u.cookie, { shareDesign: false });
    expect(off.body.uiPrefs).toMatchObject({ shareDesign: false, othersDesign: true });
    expect(await design(v.cookie)).toBeUndefined();
    await call('patch', '/api/me/ui-prefs', u.cookie, { shareDesign: true });

    await db.update(users).set({ isBanned: true }).where(eq(users.id, u.id));
    expect(await design(v.cookie)).toBeUndefined();
    await db.update(users).set({ isBanned: false, status: 'deleted' }).where(eq(users.id, u.id));
    expect(await design(v.cookie)).toBeUndefined();
  });

  it('the viewer switches are saved one by one', async () => {
    const u = await userWithAge(25);
    const res = await call('patch', '/api/me/ui-prefs', u.cookie, {
      othersDesign: false,
    });
    expect(res.body.uiPrefs).toEqual({
      tearAnimation: true,
      sendAnimation: true,
      shareDesign: true,
      othersDesign: false,
      diceAnimation: true,
    });
    // Анімація кидка кубиків (План 57) — окремо від решти.
    const dice = await call('patch', '/api/me/ui-prefs', u.cookie, { diceAnimation: false });
    expect(dice.body.uiPrefs).toMatchObject({ diceAnimation: false, othersDesign: false });
  });
});

describe('game design', () => {
  it('set on create, kept by a PATCH without it, cleared with null, copied; unknown — 400', async () => {
    const gm = await userWithAge(30, 'Майстер');
    const id = await createGame(gm.cookie, { uiTheme: 'gothic-gloom' }, true);
    const of = async (cookie?: string) =>
      (await call('get', `/api/games/${id}`, cookie)).body.uiTheme;
    expect(await of()).toBe('gothic-gloom');
    const patch = (body: object) => call('patch', `/api/games/${id}`, gm.cookie, body);
    expect((await patch({ requirements: 'Кубики' })).status).toBe(200);
    expect(await of()).toBe('gothic-gloom');
    const copy = await call('post', `/api/games/${id}/clone`, gm.cookie);
    expect([200, 201]).toContain(copy.status);
    expect(copy.body.uiTheme).toBe('gothic-gloom');
    // Лише дизайн — гра не «оновлена».
    const old = new Date('2026-01-01T00:00:00Z');
    await db.update(games).set({ updatedAt: old }).where(eq(games.id, id));
    const at = async () =>
      (await db.select({ at: games.updatedAt }).from(games).where(eq(games.id, id)))[0]!.at;
    expect((await patch({ uiTheme: 'dungeon', requirements: 'Кубики' })).status).toBe(200);
    expect(await at()).toEqual(old);
    expect((await patch({ requirements: 'Олівець' })).status).toBe(200);
    expect(await at()).not.toEqual(old);
    expect((await patch({ uiTheme: 'classic' })).status).toBe(400);
    expect((await patch({ uiTheme: null })).status).toBe(200);
    expect(await of()).toBeNull();
  });

  it('a game without a design; a design removed from the list does not break editing', async () => {
    const gm = await userWithAge(30, 'Майстер');
    const id = await createGame(gm.cookie, {}, true);
    const of = async () => (await call('get', `/api/games/${id}`, gm.cookie)).body.uiTheme;
    expect(await of()).toBeNull();
    await db
      .update(games)
      .set({ uiTheme: 'classic' as never })
      .where(eq(games.id, id));
    expect(await of()).toBeNull();
    const res = await call('patch', `/api/games/${id}`, gm.cookie, { requirements: 'Кубики' });
    expect(res.status).toBe(200);
  });

  it('a game closed to the viewer by age gives no design', async () => {
    const gm = await userWithAge(30, 'Майстер');
    const id = await createGame(gm.cookie, { uiTheme: 'dungeon', ageRating: '18+' }, true);
    const young = await userWithAge(15, 'Юний');
    const res = await call('get', `/api/games/${id}`, young.cookie);
    expect(res.body.restricted).toBe(true);
    expect(res.body).not.toHaveProperty('uiTheme');
  });
});
