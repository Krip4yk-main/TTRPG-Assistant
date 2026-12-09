import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { DICE_ROLLS_PER_MINUTE, GAME_ROLLS_SHOWN, type GameRollDto } from '@nri/shared';
import { createApp } from '../../src/app.js';
import { gameRolls } from '../../src/db/schema/index.js';
import { createGameRoll, purgeGameRolls } from '../../src/dice/game-rolls.js';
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

async function setup() {
  const gm = await userWithAge(30, 'Майстер');
  const gameId = await createGame(gm.cookie, {}, true);
  const p1 = await userWithAge(25, 'Alpha');
  const a = await call('post', `/api/games/${gameId}/applications`, p1.cookie, {
    warningsAccepted: true,
    answers: [],
  });
  expect((await call('post', `/api/applications/${a.body.id}/approve`, gm.cookie)).status).toBe(
    200,
  );
  const stranger = await userWithAge(25, 'Gamma');
  return { gm, gameId, p1, stranger };
}

describe('game dice rolls', () => {
  it('a member rolls; everyone in the game sees who rolled what, strangers do not', async () => {
    const { gm, gameId, p1, stranger } = await setup();
    const path = `/api/games/${gameId}/rolls`;
    const r = await call('post', path, p1.cookie, { expression: ' 1к6 +d20+5' });
    expect(r.status).toBe(201);
    const roll = r.body as GameRollDto;
    expect(roll.expression).toBe('1d6 + 1d20 + 5');
    expect(roll.parts).toHaveLength(3);
    const [d6, d20] = roll.parts as { values: number[] }[];
    expect(d6!.values[0]).toBeGreaterThanOrEqual(1);
    expect(d6!.values[0]).toBeLessThanOrEqual(6);
    expect(d20!.values[0]).toBeLessThanOrEqual(20);
    expect(roll.total).toBe(d6!.values[0]! + d20!.values[0]! + 5);

    const seen = await call('get', path, gm.cookie);
    expect(seen.status).toBe(200);
    expect(seen.body.items).toEqual([
      {
        ...roll,
        mine: false,
        roller: { publicId: p1.publicId, nickname: 'Alpha', avatarUrl: null },
      },
    ]);
    expect((await call('get', path, p1.cookie)).body.items[0].mine).toBe(true);
    expect((await call('get', path, stranger.cookie)).status).toBe(403);
    expect((await call('post', path, stranger.cookie, { expression: 'd6' })).status).toBe(403);
    expect((await call('get', path, '')).status).toBe(401);
  });

  it('bad expressions are refused with the reason; nothing is stored', async () => {
    const { gameId, p1 } = await setup();
    const path = `/api/games/${gameId}/rolls`;
    const bad = await call('post', path, p1.cookie, { expression: '1d6*2' });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toMatchObject({ code: 'DICE_INVALID', details: { reason: 'syntax' } });
    expect(
      (await call('post', path, p1.cookie, { expression: '101d6' })).body.error.details,
    ).toEqual({ reason: 'count' });
    expect((await call('post', path, p1.cookie, {})).status).toBe(400);
    expect(await db.select().from(gameRolls)).toEqual([]);
  });

  it('values are uniform enough: every face of a d6 shows up in 600 rolls', async () => {
    const { gameId, p1 } = await setup();
    const seen = new Map<number, number>();
    const roll = await createGameRoll(deps, p1.id, gameId, { expression: '100d6' });
    const more = await createGameRoll(deps, p1.id, gameId, { expression: '100d6' });
    for (const r of [roll, more]) {
      for (const v of (r.parts[0] as { values: number[] }).values)
        seen.set(v, (seen.get(v) ?? 0) + 1);
    }
    expect([...seen.keys()].sort()).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('feed shows the latest rolls first, capped; rate limit per user', async () => {
    const { gameId, p1 } = await setup();
    for (let i = 0; i < GAME_ROLLS_SHOWN + 2; i++) {
      await db.insert(gameRolls).values({
        gameId,
        userId: p1.id,
        expression: '1d6',
        parts: [{ kind: 'dice', sign: 1, sides: 6, values: [1] }],
        total: i,
      });
    }
    const list = await call('get', `/api/games/${gameId}/rolls`, p1.cookie);
    expect(list.body.items).toHaveLength(GAME_ROLLS_SHOWN);
    expect(list.body.items[0].total).toBe(GAME_ROLLS_SHOWN + 1);
    expect(list.body.hasMore).toBe(true);

    const path = `/api/games/${gameId}/rolls`;
    for (let i = 0; i < DICE_ROLLS_PER_MINUTE; i++) {
      expect((await call('post', path, p1.cookie, { expression: 'd4' })).status).toBe(201);
    }
    expect((await call('post', path, p1.cookie, { expression: 'd4' })).status).toBe(429);
  });

  it('older rolls come page by page before a cursor; hidden ones stay hidden', async () => {
    const { gm, gameId, p1 } = await setup();
    const path = `/api/games/${gameId}/rolls`;
    const total = GAME_ROLLS_SHOWN * 2 + 3;
    for (let i = 0; i < total; i++) {
      await db.insert(gameRolls).values({
        gameId,
        userId: gm.id,
        expression: '1d6',
        parts: [{ kind: 'dice', sign: 1, sides: 6, values: [1] }],
        total: i,
        // Кожен десятий — прихований кидок майстра: гравець його не бачить ні на якій сторінці.
        hidden: i % 10 === 0,
      });
    }
    const pages: GameRollDto[][] = [];
    let before: number | undefined;
    for (;;) {
      const res = await call('get', before ? `${path}?before=${before}` : path, p1.cookie);
      expect(res.status).toBe(200);
      pages.push(res.body.items);
      if (!res.body.hasMore) break;
      before = res.body.items.at(-1).id;
    }
    const seen = pages.flat();
    const visible = Array.from({ length: total }, (_, i) => i).filter((i) => i % 10 !== 0);
    expect(seen.map((r) => r.total)).toEqual(visible.reverse());
    expect(pages.slice(0, -1).every((p) => p.length === GAME_ROLLS_SHOWN)).toBe(true);
    expect(new Set(seen.map((r) => r.id)).size).toBe(seen.length);

    // Майстер бачить і приховані; остання сторінка рівно повна — hasMore чесне (false).
    const gmAll: GameRollDto[] = [];
    before = undefined;
    for (;;) {
      const res = await call('get', before ? `${path}?before=${before}` : path, gm.cookie);
      gmAll.push(...res.body.items);
      if (!res.body.hasMore) break;
      before = res.body.items.at(-1).id;
    }
    expect(gmAll).toHaveLength(total);
    const oldest = gmAll.at(-1)!.id;
    expect((await call('get', `${path}?before=${oldest}`, gm.cookie)).body).toEqual({
      items: [],
      hasMore: false,
    });

    for (const bad of ['0', '-5', 'abc', '1.5']) {
      expect((await call('get', `${path}?before=${bad}`, p1.cookie)).status).toBe(400);
    }
  });

  it('members get a live «rolls» ping; old rolls are purged after 30 days', async () => {
    const pings: { room: string; payload: unknown }[] = [];
    const hub = {
      toRoom: (room: string, _e: string, payload: unknown) => pings.push({ room, payload }),
      toUser: () => {},
    };
    const rt = { ...deps, realtime: hub } as unknown as typeof deps;
    const { gameId, p1 } = await setup();
    const fresh = await createGameRoll(rt, p1.id, gameId, { expression: '2d8' });
    expect(pings).toEqual([
      { room: `game-members:${gameId}`, payload: { gameId, scope: 'rolls' } },
    ]);

    const old = await createGameRoll(deps, p1.id, gameId, { expression: 'd8' });
    const now = new Date();
    await db
      .update(gameRolls)
      .set({ createdAt: new Date(now.getTime() - 31 * 86_400_000) })
      .where(eq(gameRolls.id, old.id));
    expect(await purgeGameRolls(deps, now)).toBe(1);
    expect((await db.select().from(gameRolls)).map((r) => r.id)).toEqual([fresh.id]);
  });
});
