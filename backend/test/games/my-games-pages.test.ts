import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { MY_GAMES_PAGE, type GameStatus, type MyGamesOverviewDto } from '@nri/shared';
import { createApp } from '../../src/app.js';
import { games } from '../../src/db/schema/index.js';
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

/** Копії вже створеної гри зі статусом `status` — прямо в базу (без лімітів створення). */
async function clone(sourceId: number, status: GameStatus, n: number) {
  const [row] = await db.select().from(games).where(eq(games.id, sourceId));
  const rest: Partial<typeof row> = { ...row };
  delete rest.id;
  for (let i = 0; i < n; i++) {
    await db
      .insert(games)
      .values({ ...(rest as typeof games.$inferInsert), title: `${status} ${i}`, status });
  }
}

describe('GET /api/games/mine (pages)', () => {
  it('current games — all; finished and cancelled — page by page with full counts', async () => {
    const gm = await userWithAge(30, 'Gm');
    const live = await createGame(gm.cookie, {}, true);
    await clone(live, 'started', 2);
    await clone(live, 'finished', MY_GAMES_PAGE * 2 + 1);
    await clone(live, 'cancelled', 3);

    const res = await call('get', '/api/games/mine/overview', gm.cookie);
    expect(res.status).toBe(200);
    const body = res.body as MyGamesOverviewDto;
    const count = (s: GameStatus) => body.items.filter((g) => g.status === s).length;
    expect(count('recruiting')).toBe(1);
    expect(count('started')).toBe(2);
    expect(count('finished')).toBe(MY_GAMES_PAGE);
    expect(count('cancelled')).toBe(3);
    expect(body.totals).toEqual({ finished: MY_GAMES_PAGE * 2 + 1, cancelled: 3 });
    expect(Object.keys(body.more)).toEqual(['finished']);

    const seen = new Set(body.items.filter((g) => g.status === 'finished').map((g) => g.id));
    let before: number | null = body.more.finished!;
    while (before !== null) {
      const page = await call(
        'get',
        `/api/games/mine/history?status=finished&before=${before}`,
        gm.cookie,
      );
      expect(page.status).toBe(200);
      for (const g of page.body.items as { id: number; status: string }[]) {
        expect(g.status).toBe('finished');
        expect(g.id).toBeLessThan(before);
        seen.add(g.id);
      }
      before = page.body.nextCursor;
    }
    expect(seen.size).toBe(MY_GAMES_PAGE * 2 + 1);

    // Чужі ігри не потрапляють; поточні статуси сторінками не беруться.
    const other = await userWithAge(30, 'Other');
    const mine = await call('get', '/api/games/mine/overview', other.cookie);
    expect(mine.body).toEqual({ items: [], more: {}, totals: {} });
    expect((await call('get', '/api/games/mine/history?status=started', gm.cookie)).status).toBe(
      400,
    );
    expect((await call('get', '/api/games/mine/overview', '')).status).toBe(401);
  });
});
