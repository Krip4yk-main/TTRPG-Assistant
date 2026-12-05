import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { asc, eq } from 'drizzle-orm';
import { localDate, toZoned } from '@nri/shared';
import { createApp } from '../../src/app.js';
import {
  availabilityDays,
  availabilitySlots,
  events,
  games,
  gameSessions,
  users,
} from '../../src/db/schema/index.js';
import { closeDeps, resetDb, testDeps } from '../helpers.js';
import { harness } from '../games/fixtures.js';

/** План 66: перенесення позначок календаря й сесій майстра при зміні поясу. */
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

const KYIV = 'Europe/Kyiv';
const BERLIN = 'Europe/Berlin';
const change = (cookie: string, body: object) => call('patch', '/api/me/timezone', cookie, body);

async function kyivUser(name: string) {
  const u = await userWithAge(30, name);
  await db.update(users).set({ timezone: KYIV }).where(eq(users.id, u.id));
  return u;
}

describe('calendar marks', () => {
  it('moveMarks: the same real moments (Tue 19–23 Kyiv → Tue 18–22 Berlin); special days too', async () => {
    const u = await kyivUser('U');
    await db
      .insert(availabilitySlots)
      .values({ userId: u.id, weekday: 1, startMin: 1140, endMin: 1380 });
    const tomorrow = localDate(new Date(Date.now() + 86_400_000), KYIV);
    await db.insert(availabilityDays).values({
      userId: u.id,
      date: tomorrow,
      slots: [{ startMin: 600, endMin: 720 }],
      busySlots: [],
    });
    const res = await change(u.cookie, { timezone: BERLIN, moveMarks: true });
    expect(res.status).toBe(200);
    expect(res.body.timezone).toBe(BERLIN);
    const slots = await db
      .select()
      .from(availabilitySlots)
      .where(eq(availabilitySlots.userId, u.id));
    expect(slots.map(({ weekday, startMin, endMin }) => ({ weekday, startMin, endMin }))).toEqual([
      { weekday: 1, startMin: 1080, endMin: 1320 },
    ]);
    const [day] = await db
      .select()
      .from(availabilityDays)
      .where(eq(availabilityDays.date, tomorrow));
    expect(day!.slots).toEqual([{ startMin: 540, endMin: 660 }]);
  });

  it('without moveMarks (default) — the marks stay as they were (wall-clock time)', async () => {
    const u = await kyivUser('U');
    await db
      .insert(availabilitySlots)
      .values({ userId: u.id, weekday: 1, startMin: 1140, endMin: 1380 });
    expect((await change(u.cookie, { timezone: BERLIN })).status).toBe(200);
    const [s] = await db.select().from(availabilitySlots).where(eq(availabilitySlots.userId, u.id));
    expect([s!.startMin, s!.endMin]).toEqual([1140, 1380]);
  });
});

/** Кампанія майстра з першою сесією за 3 дні о 16:00Z (18:00 чи 19:00 за Києвом). */
async function gmCampaign() {
  const gm = await kyivUser('Gm');
  const first = new Date(Date.now() + 3 * 86_400_000);
  first.setUTCHours(16, 0, 0, 0);
  const z = toZoned(first, KYIV);
  const gameId = await createGame(
    gm.cookie,
    { startsAt: first.toISOString(), weekdays: [z.weekday] },
    true,
  );
  const sessions = () =>
    db
      .select()
      .from(gameSessions)
      .where(eq(gameSessions.gameId, gameId))
      .orderBy(asc(gameSessions.startsAt));
  return { gm, gameId, first, sessions };
}

describe('GM sessions', () => {
  it('keep (default): neither the games nor the sessions change', async () => {
    const { gm, gameId, sessions } = await gmCampaign();
    const before = (await sessions()).map((s) => s.startsAt.getTime());
    await change(gm.cookie, { timezone: BERLIN });
    const [g] = await db.select().from(games).where(eq(games.id, gameId));
    expect(g!.timezone).toBe(KYIV);
    expect((await sessions()).map((s) => s.startsAt.getTime())).toEqual(before);
  });

  it('moment: the game moves to the new zone, sessions stay at the same moments, no notifications', async () => {
    const { gm, gameId, sessions } = await gmCampaign();
    const before = (await sessions()).map((s) => s.startsAt.getTime());
    await db.delete(events);
    await change(gm.cookie, { timezone: BERLIN, sessions: 'moment' });
    const [g] = await db.select().from(games).where(eq(games.id, gameId));
    expect(g!.timezone).toBe(BERLIN);
    expect((await sessions()).map((s) => s.startsAt.getTime())).toEqual(before);
    const types = (await db.select().from(events)).map((e) => e.type);
    expect(types).not.toContain('game.rule_changed');
  });

  it('wallclock: the same clock time — now in Berlin (an hour later in real time); members are told', async () => {
    const { gm, gameId, first, sessions } = await gmCampaign();
    expect((await sessions()).length).toBeGreaterThan(0);
    await db.delete(events);
    await change(gm.cookie, { timezone: BERLIN, sessions: 'wallclock' });
    const [g] = await db.select().from(games).where(eq(games.id, gameId));
    expect(g!.timezone).toBe(BERLIN);
    // Київ на годину попереду Берліна — і взимку, і влітку.
    expect(g!.startsAt!.getTime()).toBe(first.getTime() + 3_600_000);
    const wall = toZoned(first, KYIV);
    const live = (await sessions()).filter((s) => s.status === 'scheduled');
    expect(live.length).toBeGreaterThan(0);
    for (const s of live) {
      const z = toZoned(s.startsAt, BERLIN);
      expect([z.hour, z.minute]).toEqual([wall.hour, wall.minute]);
    }
    expect((await db.select().from(events)).map((e) => e.type)).toContain('game.rule_changed');
  });
});
