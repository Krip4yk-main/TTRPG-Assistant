import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import type { CatalogDto, GameRollDto } from '@nri/shared';
import { createApp } from '../../src/app.js';
import {
  gameRolls,
  gameSessions,
  gameSystems,
  games,
  notifications,
  userAchievements,
  userDiceStats,
  users,
} from '../../src/db/schema/index.js';
import { checkDiceSuspicion, DICE_SPAM_PER_DAY } from '../../src/dice/dice-suspicion.js';
import { closeDeps, resetDb, testDeps } from '../helpers.js';
import { harness } from '../games/fixtures.js';

const deps = await testDeps();
const { db, redis } = deps;
const app = createApp(deps);
const { userWithAge, call, createGame } = harness(deps, app);

// Каталог — сид міграції: правила систем відновлюємо після кожного тесту.
const seeded = await db.select().from(gameSystems);
async function cleanup() {
  await resetDb(db);
  for (const { id, ...row } of seeded) {
    await db.update(gameSystems).set(row).where(eq(gameSystems.id, id));
  }
}
beforeEach(async () => {
  await redis.flushdb();
  await cleanup();
});
afterEach(cleanup);
afterAll(async () => {
  await redis.flushdb();
  await closeDeps(deps);
});

async function join(gameId: number, gmCookie: string, name: string) {
  const p = await userWithAge(25, name);
  const a = await call('post', `/api/games/${gameId}/applications`, p.cookie, {
    warningsAccepted: true,
    answers: [],
  });
  expect((await call('post', `/api/applications/${a.body.id}/approve`, gmCookie)).status).toBe(200);
  return p;
}

async function setup() {
  const gm = await userWithAge(30, 'Майстер');
  const gameId = await createGame(gm.cookie, {}, true);
  const p1 = await join(gameId, gm.cookie, 'Alpha');
  const p2 = await join(gameId, gm.cookie, 'Beta');
  return { gm, gameId, p1, p2, path: `/api/games/${gameId}/rolls` };
}

/** Сесія гри, що йде зараз: кидки поруч із нею зараховуються. */
async function sessionNow(gameId: number) {
  await db.insert(gameSessions).values({
    gameId,
    startsAt: new Date(Date.now() - 30 * 60_000),
    durationMinutes: 180,
    origin: 'manual',
  });
}

async function systemOf(gameId: number) {
  const [g] = await db.select({ id: games.systemId }).from(games).where(eq(games.id, gameId));
  return g!.id!;
}

const ids = (r: { body: { items: GameRollDto[] } }) => r.body.items.map((i) => i.id);
const earned = async (userId: number) =>
  (await db.select().from(userAchievements).where(eq(userAchievements.userId, userId)))
    .map((a) => a.key)
    .sort();

describe('hidden rolls', () => {
  it('a GM roll only the GM sees; a player roll the player and the GM see', async () => {
    const { gm, p1, p2, path } = await setup();
    const gmRoll = (await call('post', path, gm.cookie, { expression: 'd20', hidden: true }))
      .body as GameRollDto;
    expect(gmRoll.hidden).toBe(true);
    const p1Roll = (await call('post', path, p1.cookie, { expression: 'd6', hidden: true }))
      .body as GameRollDto;
    const open = (await call('post', path, p2.cookie, { expression: 'd8' })).body as GameRollDto;

    expect(ids(await call('get', path, gm.cookie))).toEqual([open.id, p1Roll.id, gmRoll.id]);
    expect(ids(await call('get', path, p1.cookie))).toEqual([open.id, p1Roll.id]);
    expect(ids(await call('get', path, p2.cookie))).toEqual([open.id]);
  });
});

describe('crits by the system rules', () => {
  it('the game system decides; a roll that does not fit the rule is neither', async () => {
    const { gameId, p1, path } = await setup();
    await db
      .update(gameSystems)
      .set({ diceRules: { mode: 'single', sides: 2, crit: [2, 2], fail: [1, 1] } })
      .where(eq(gameSystems.id, await systemOf(gameId)));
    const r = (await call('post', path, p1.cookie, { expression: 'd2+3' })).body as GameRollDto;
    const v = (r.parts[0] as { values: number[] }).values[0];
    expect(r.outcome).toBe(v === 2 ? 'crit' : 'fail');
    expect((await call('post', path, p1.cookie, { expression: '2d2' })).body.outcome).toBeNull();
    expect((await call('get', path, p1.cookie)).body.items[1].outcome).toBe(r.outcome);
  });

  it('unknown rules fall back to 20 / 1 on a d20', async () => {
    const { gameId, p1, path } = await setup();
    await db
      .update(gameSystems)
      .set({ diceRules: null })
      .where(eq(gameSystems.id, await systemOf(gameId)));
    for (let i = 0; i < 3; i++) {
      const r = (await call('post', path, p1.cookie, { expression: 'd20' })).body as GameRollDto;
      const v = (r.parts[0] as { values: number[] }).values[0];
      expect(r.outcome).toBe(v === 20 ? 'crit' : v === 1 ? 'fail' : null);
    }
  });
});

describe('dice achievements', () => {
  it('any roll gives the first roll; only rolls near a session count for the rest', async () => {
    const { gameId, gm, p1, path } = await setup();
    await db
      .update(gameSystems)
      .set({ diceRules: { mode: 'single', sides: 2, crit: [2, 2], fail: [1, 1] } })
      .where(eq(gameSystems.id, await systemOf(gameId)));
    await call('post', path, p1.cookie, { expression: 'd2' });
    let [s] = await db.select().from(userDiceStats).where(eq(userDiceStats.userId, p1.id));
    expect(s).toMatchObject({ counted: 0, sidesMask: 0, critAt: null, failAt: null });
    expect(await earned(p1.id)).toEqual(['dice_first']);

    await sessionNow(gameId);
    for (const e of ['d4', 'd6', 'd8', 'd10', 'd12', 'd20', 'd100']) {
      await call('post', path, p1.cookie, { expression: e });
    }
    for (let i = 0; i < 6; i++) await call('post', path, p1.cookie, { expression: 'd2' });
    [s] = await db.select().from(userDiceStats).where(eq(userDiceStats.userId, p1.id));
    expect(s!.counted).toBe(13);
    expect(s!.bagAt).not.toBeNull();
    // Шість d2: крит і провал майже напевно (1 − 2·0,5⁶ ≈ 97 %); перевіряємо узгодженість.
    const keys = await earned(p1.id);
    expect(keys).toContain('dice_bag');
    expect(keys.includes('dice_crit')).toBe(s!.critAt !== null);
    expect(keys.includes('dice_fail')).toBe(s!.failAt !== null);
    // Прихований кидок майстра теж рахується йому.
    await call('post', path, gm.cookie, { expression: 'd20', hidden: true });
    expect(await earned(gm.id)).toContain('dice_first');
  });

  it('a crit right after a fail, the other way round, three crits in a row', async () => {
    const { gameId, p1, path } = await setup();
    await db
      .update(gameSystems)
      .set({ diceRules: { mode: 'single', sides: 2, crit: [2, 2], fail: [1, 1] } })
      .where(eq(gameSystems.id, await systemOf(gameId)));
    await sessionNow(gameId);
    const seq: (string | null)[] = [];
    for (let i = 0; i < 24; i++) {
      seq.push(
        ((await call('post', path, p1.cookie, { expression: 'd2' })).body as GameRollDto).outcome,
      );
    }
    const s = seq.join(',');
    const keys = await earned(p1.id);
    expect(keys.includes('dice_rise')).toBe(s.includes('fail,crit'));
    expect(keys.includes('dice_fall')).toBe(s.includes('crit,fail'));
    expect(keys.includes('dice_streak')).toBe(s.includes('crit,crit,crit'));
  });

  it('a lone GM (no members) never counts', async () => {
    const gm = await userWithAge(30, 'Самотній');
    const gameId = await createGame(gm.cookie, {}, true);
    await sessionNow(gameId);
    await call('post', `/api/games/${gameId}/rolls`, gm.cookie, { expression: 'd20' });
    const [s] = await db.select().from(userDiceStats).where(eq(userDiceStats.userId, gm.id));
    expect(s!.counted).toBe(0);
  });
});

describe('suspicious rolls → admins only', () => {
  it('a roll flood notifies admins and the owner once a week; the player hears nothing', async () => {
    const { gameId, p1 } = await setup();
    const admin = await userWithAge(30, 'Адмін');
    await db.update(users).set({ role: 'admin' }).where(eq(users.id, admin.id));
    const mod = await userWithAge(30, 'Модератор');
    await db.update(users).set({ role: 'moderator' }).where(eq(users.id, mod.id));
    const now = new Date();
    await db.insert(gameRolls).values(
      Array.from({ length: DICE_SPAM_PER_DAY }, () => ({
        gameId,
        userId: p1.id,
        expression: '1d20',
        parts: [{ kind: 'dice' as const, sign: 1 as const, sides: 20, values: [7] }],
        total: 7,
        createdAt: new Date(now.getTime() - 60_000),
      })),
    );
    expect(await checkDiceSuspicion(deps, now)).toBe(1);
    const sent = await db
      .select()
      .from(notifications)
      .where(eq(notifications.type, 'game.dice_suspicious'));
    expect(sent.map((n) => n.userId)).toEqual([admin.id]);
    expect(sent[0]!.payload).toMatchObject({
      gameId,
      count: DICE_SPAM_PER_DAY,
      diceReason: 'roll_spam',
    });
    expect(await checkDiceSuspicion(deps, now)).toBe(0);
    expect(
      await db
        .select()
        .from(notifications)
        .where(
          and(eq(notifications.userId, p1.id), eq(notifications.type, 'game.dice_suspicious')),
        ),
    ).toEqual([]);
  });

  it('100 rolls with none near a session: off_session', async () => {
    const { gameId, p1 } = await setup();
    const admin = await userWithAge(30, 'Адмін');
    await db.update(users).set({ role: 'owner' }).where(eq(users.id, admin.id));
    const now = new Date();
    await db.insert(gameRolls).values(
      Array.from({ length: 100 }, () => ({
        gameId,
        userId: p1.id,
        expression: '1d20',
        parts: [{ kind: 'dice' as const, sign: 1 as const, sides: 20, values: [7] }],
        total: 7,
        createdAt: new Date(now.getTime() - 60_000),
      })),
    );
    await checkDiceSuspicion(deps, now);
    const [n] = await db
      .select()
      .from(notifications)
      .where(eq(notifications.type, 'game.dice_suspicious'));
    expect(n!.payload).toMatchObject({ diceReason: 'off_session', count: 100 });
  });
});

describe('catalog dice rules', () => {
  it('admins edit the rules; the public catalog shows them; junk is refused', async () => {
    const admin = await userWithAge(30, 'Адмін');
    await db.update(users).set({ role: 'admin' }).where(eq(users.id, admin.id));
    const [sys] = await db.select().from(gameSystems).where(eq(gameSystems.slug, 'gurps'));
    expect(sys!.diceRules).toEqual({
      mode: 'sum',
      sides: 6,
      count: 3,
      crit: [3, 4],
      fail: [17, 18],
    });
    const url = `/api/admin/catalog/systems/${sys!.id}`;
    const rules = { mode: 'pool', sides: 6, critMax: 2, failHalfOnes: true };
    const ok = await call('patch', url, admin.cookie, { diceRules: rules });
    expect(ok.status).toBe(200);
    expect(ok.body.diceRules).toEqual(rules);
    const pub = (await call('get', '/api/catalog')).body as CatalogDto;
    expect(pub.systems.find((s) => s.slug === 'gurps')!.diceRules).toEqual(rules);
    expect(pub.systems.find((s) => s.slug === 'fate')!.diceRules).toBeNull();
    const bad = await call('patch', url, admin.cookie, {
      diceRules: { mode: 'single', sides: 20, crit: [25, 30], fail: null },
    });
    expect(bad.status).toBe(400);
    expect((await call('patch', url, admin.cookie, { diceRules: null })).body.diceRules).toBeNull();
  });
});

describe('calendar achievements', () => {
  it('six hours in the typical week; special days in three future weeks', async () => {
    const u = await userWithAge(25, 'Календар');
    const slots = [0, 1, 2].map((weekday) => ({ weekday, startMin: 18 * 60, endMin: 20 * 60 }));
    const today = new Date();
    const iso = (d: number) =>
      new Date(today.getTime() + d * 86_400_000).toISOString().slice(0, 10);
    const days = [8, 15, 22].map((d) => ({
      date: iso(d),
      slots: [{ startMin: 600, endMin: 720 }],
      busySlots: [],
    }));
    const r = await call('put', '/api/me/availability', u.cookie, { slots, busyDates: [], days });
    expect(r.status).toBe(200);
    expect(await earned(u.id)).toEqual(['calendar_ahead', 'calendar_week']);
  });

  it('less than six hours earns nothing', async () => {
    const u = await userWithAge(25, 'Мало');
    const slots = [{ weekday: 0, startMin: 18 * 60, endMin: 20 * 60 }];
    await call('put', '/api/me/availability', u.cookie, { slots, busyDates: [] });
    expect(await earned(u.id)).toEqual([]);
  });
});
