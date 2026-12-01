import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { newTour, TOUR_REMIND_MS, TOUR_TAB_REMIND_MS, type TourState } from '@nri/shared';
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
  it('once, a day after declining or a show that just broke off; not after a deliberate postpone', async () => {
    const declined = await newcomer();
    await declined.act({ type: 'decline' });
    const left = await newcomer();
    await left.act({ type: 'see', key: 'welcome' });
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

  it('at once when the person goes to another page; never twice', async () => {
    const u = await newcomer();
    await u.act({ type: 'start', role: 'player' });
    await u.act({ type: 'see', key: 'search' });
    await u.act({ type: 'leave' });
    const list = () => db.select().from(notifications).where(eq(notifications.userId, u.id));
    expect((await list()).map((x) => x.type)).toEqual(['tour.reminder']);
    expect(await runTourReminders(deps, inDay())).toEqual([]);
    await u.act({ type: 'resume' });
    await u.act({ type: 'leave' });
    await u.act({ type: 'decline' });
    expect(await runTourReminders(deps, inDay())).toEqual([]);
    expect(await list()).toHaveLength(1);

    // Перезавантажили: показ триває, нагадування немає. Закрили: за десять хвилин.
    const soon = () => new Date(Date.now() + TOUR_TAB_REMIND_MS + 1000);
    const r = await newcomer();
    await r.act({ type: 'see', key: 'welcome' });
    await r.act({ type: 'leave', tab: true });
    await r.act({ type: 'see', key: 'welcome' });
    expect(await runTourReminders(deps, soon())).toEqual([]);
    await r.act({ type: 'leave', tab: true });
    expect(await runTourReminders(deps, new Date())).toEqual([]);
    expect(await runTourReminders(deps, soon())).toEqual([r.id]);
    expect(await db.select().from(notifications)).toHaveLength(2);

    // Свідомо перенесли: запізнілий відхід нагадування не дає.
    const p = await newcomer();
    await p.act({ type: 'see', key: 'welcome' });
    await p.act({ type: 'postpone' });
    await p.act({ type: 'leave' });
    expect(await db.select().from(notifications)).toHaveLength(2);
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
