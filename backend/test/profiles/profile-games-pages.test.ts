import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { PROFILE_GAMES_PAGE } from '@nri/shared';
import { createApp } from '../../src/app.js';
import { games } from '../../src/db/schema/index.js';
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

/** Копії опублікованої гри прямо в базу (без лімітів створення). */
async function clone(sourceId: number, n: number) {
  const [row] = await db.select().from(games).where(eq(games.id, sourceId));
  const copy: Partial<typeof row> = { ...row };
  delete copy.id;
  for (let i = 0; i < n; i++) {
    await db
      .insert(games)
      .values({ ...(copy as typeof games.$inferInsert), title: `Гра ${i}`, status: 'finished' });
  }
}

describe('profile games pages', () => {
  it('the profile has the first page; the rest come by offset without repeats', async () => {
    const gm = await userWithAge(30, 'Gm');
    const first = await createGame(gm.cookie, {}, true);
    const total = PROFILE_GAMES_PAGE * 2 + 5;
    await clone(first, total - 1);

    const profile = await call('get', `/api/users/${gm.publicId}`, '');
    expect(profile.status).toBe(200);
    expect(profile.body.gamesAsGm).toHaveLength(PROFILE_GAMES_PAGE);
    expect(profile.body.gamesAsGmMore).toBe(true);
    expect(profile.body.gamesAsPlayerMore).toBeUndefined();

    const ids = new Set<number>(profile.body.gamesAsGm.map((g: { id: number }) => g.id));
    let offset = PROFILE_GAMES_PAGE;
    for (;;) {
      const page = await call(
        'get',
        `/api/users/${gm.publicId}/games?role=gm&offset=${offset}`,
        '',
      );
      expect(page.status).toBe(200);
      for (const g of page.body.items as { id: number }[]) ids.add(g.id);
      offset += page.body.items.length;
      if (!page.body.more) break;
    }
    expect(ids.size).toBe(total);

    const player = await call('get', `/api/users/${gm.publicId}/games?role=player&offset=1`, '');
    expect(player.body).toEqual({ items: [], more: false });
    for (const bad of ['role=nope&offset=1', 'role=gm&offset=0', 'role=gm']) {
      expect((await call('get', `/api/users/${gm.publicId}/games?${bad}`, '')).status).toBe(400);
    }
    expect((await call('get', '/api/users/nobody00/games?role=gm&offset=1', '')).status).toBe(404);
  });
});
