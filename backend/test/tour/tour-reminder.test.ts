import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { newTour, TOUR_REMIND_MS, type TourState } from '@nri/shared';
import { createApp } from '../../src/app.js';
import {
  notifications,
  telegramOutbox,
  userAchievements,
  users,
} from '../../src/db/schema/index.js';
import { runDailyAchievements } from '../../src/achievements/award.job.js';
import { runTourReminders } from '../../src/tour/tour-reminder.job.js';
import { closeDeps, createUser, resetDb, testDeps } from '../helpers.js';
import { harness } from '../games/fixtures.js';

const deps = await testDeps();
const { db, redis } = deps;
const app = createApp(deps);
const { call, login } = harness(deps, app);

beforeEach(async () => {
  await redis.flushdb();
  await resetDb(db);
});
afterAll(async () => {
  await redis.flushdb();
  await closeDeps(deps);
});

let n = 0;
async function newcomer(tour: TourState | null = newTour()) {
  const u = await createUser(db, { nickname: `Hero${++n}`, tour });
  const cookie = await login(u.id);
  const act = async (action: object) => {
    const res = await call('post', '/api/me/tour', cookie, { action });
    expect(res.status).toBe(200);
  };
  return { id: u.id, act };
}
const inDay = () => new Date(Date.now() + TOUR_REMIND_MS + 1000);
const keysOf = async (userId: number) =>
  (await db.select().from(userAchievements).where(eq(userAchievements.userId, userId))).map(
    (a) => a.key,
  );

const PLAYER = ['search', 'gameCard', 'myGames', 'calendar', 'notifications', 'profile'];

describe('tour reminder', () => {
  it('once, a day after declining or leaving; not after a deliberate postpone', async () => {
    const declined = await newcomer();
    await declined.act({ type: 'decline' });
    const left = await newcomer();
    await left.act({ type: 'see', key: 'welcome' });
    await left.act({ type: 'leave' });
    const postponed = await newcomer();
    await postponed.act({ type: 'see', key: 'welcome' });
    await postponed.act({ type: 'postpone' });
    await newcomer();
    await newcomer(null);
    expect(await runTourReminders(deps, new Date())).toEqual([]);
    expect(await runTourReminders(deps, inDay())).toEqual([declined.id, left.id]);
    expect(await runTourReminders(deps, inDay())).toEqual([]);
    // І після нового показу з новою відмовою.
    await declined.act({ type: 'reset' });
    await declined.act({ type: 'decline' });
    expect(await runTourReminders(deps, inDay())).toEqual([]);
    const rows = await db.select().from(notifications);
    expect(rows.map((n) => [n.userId, n.type])).toEqual([
      [declined.id, 'tour.reminder'],
      [left.id, 'tour.reminder'],
    ]);
    expect(await db.select().from(telegramOutbox)).toEqual([]);
  });

  it('nothing for a banned, deleted or already trained account', async () => {
    const old = new Date(Date.now() - 9 * TOUR_REMIND_MS).toISOString();
    const declined: TourState = { ...newTour(), status: 'declined', leftAt: old };
    const banned = await newcomer(declined);
    await db.update(users).set({ isBanned: true }).where(eq(users.id, banned.id));
    const gone = await newcomer(declined);
    await db.update(users).set({ status: 'deleted' }).where(eq(users.id, gone.id));
    await newcomer({ ...declined, finishedAt: old });
    expect(await runTourReminders(deps, new Date())).toEqual([]);
  });
});

describe('tour achievement', () => {
  it('right after passing, once; not for skipping', async () => {
    const u = await newcomer();
    await u.act({ type: 'start', role: 'player' });
    for (const key of PLAYER) await u.act({ type: 'see', key });
    await u.act({ type: 'finish' });
    expect(await keysOf(u.id)).toEqual(['tour_done']);
    const [note] = await db.select().from(notifications);
    expect(note).toMatchObject({ type: 'achievement.earned', userId: u.id });

    const lazy = await newcomer();
    await lazy.act({ type: 'start', role: 'player' });
    await lazy.act({ type: 'see', key: 'search' });
    await lazy.act({ type: 'finish' });
    expect(await keysOf(lazy.id)).toEqual([]);
    await runDailyAchievements(deps);
    expect(await keysOf(lazy.id)).toEqual([]);
    expect(await db.select().from(notifications)).toHaveLength(1);
  });

  it('those who passed it earlier get it from the daily run', async () => {
    const seen = Object.fromEntries(PLAYER.map((k) => [k, 1]));
    const u = await newcomer({ ...newTour(), role: 'player', status: 'done', seen });
    await runDailyAchievements(deps);
    expect(await keysOf(u.id)).toEqual(['tour_done']);
  });
});
