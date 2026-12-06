import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { NO_NEXT_SESSION_AFTER_MS } from '@nri/shared';
import {
  gameSessions,
  gameSystems,
  games,
  genres,
  notificationPrefs,
  notifications,
  users,
} from '../../src/db/schema/index.js';
import {
  NEXT_SESSION_NUDGE_EVERY_MS,
  NEXT_SESSION_NUDGE_JOB,
  runNextSessionNudges,
} from '../../src/games/next-session-nudge.js';
import { registerJobs } from '../../src/jobs/index.js';
import { getHandler, getRecurring, resetRegistry } from '../../src/jobs/registry.js';
import { closeDeps, createUser, resetDb, testDeps } from '../helpers.js';

const deps = await testDeps();
const { db, redis } = deps;

beforeEach(async () => {
  await redis.flushdb();
  await resetDb(db);
});
afterAll(async () => {
  resetRegistry();
  await redis.flushdb();
  await closeDeps(deps);
});

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const t0 = Math.floor(Date.now() / 60_000) * 60_000;
const at = (ms: number) => new Date(t0 + ms);

async function insertGame(
  gmUserId: number,
  patch: Partial<typeof games.$inferInsert> = {},
): Promise<number> {
  const [s] = await db.select({ id: gameSystems.id }).from(gameSystems).limit(1);
  const [g] = await db.select({ id: genres.id }).from(genres).limit(1);
  const [r] = await db
    .insert(games)
    .values({
      gmUserId,
      title: 'Вежа на болоті',
      description: '',
      systemId: s!.id,
      genreId: g!.id,
      format: 'online',
      platform: 'Foundry',
      kind: 'module',
      startsAt: at(-3 * DAY),
      durationMinutes: 240,
      recurrence: 'none',
      weekdays: [],
      timezone: 'Europe/Kyiv',
      minPlayers: 1,
      maxPlayers: 5,
      status: 'started',
      publishedAt: at(-10 * DAY),
      startedAt: at(-3 * DAY),
      ...patch,
    })
    .$returningId();
  return r!.id;
}

const session = (
  gameId: number,
  startsAt: Date,
  status: 'scheduled' | 'done' | 'cancelled' = 'scheduled',
) =>
  db.insert(gameSessions).values({
    gameId,
    origin: 'rule',
    startsAt,
    ruleStartsAt: startsAt,
    durationMinutes: 240,
    status,
    ...(status === 'done' ? { doneAt: startsAt } : {}),
  });

const notesOf = async (userId: number) =>
  (await db.select().from(notifications).where(eq(notifications.userId, userId))).filter(
    (n) => n.type === 'game.no_next_session',
  );

describe('«Наступної сесії ще немає» (План 68)', () => {
  it('registered hourly', () => {
    resetRegistry();
    registerJobs();
    expect(getHandler(NEXT_SESSION_NUDGE_JOB)).toBeTypeOf('function');
    expect(getRecurring(NEXT_SESSION_NUDGE_JOB)).toEqual({ everyMs: NEXT_SESSION_NUDGE_EVERY_MS });
  });

  it('12 h after the last session with nothing ahead → the GM once; again only after 7 days', async () => {
    const gm = await createUser(db);
    const id = await insertGame(gm.id);
    await session(id, at(0), 'done');
    // Сесія щойно була — ще рано.
    expect(await runNextSessionNudges(deps, at(NO_NEXT_SESSION_AFTER_MS - HOUR))).toEqual([]);
    expect(await runNextSessionNudges(deps, at(NO_NEXT_SESSION_AFTER_MS))).toEqual([id]);
    // Повтор, перезапуск — без дубля; до 7 днів — нічого.
    expect(await runNextSessionNudges(deps, at(NO_NEXT_SESSION_AFTER_MS + HOUR))).toEqual([]);
    expect(await runNextSessionNudges(deps, at(6 * DAY))).toEqual([]);
    expect(await notesOf(gm.id)).toHaveLength(1);
    expect((await notesOf(gm.id))[0]).toMatchObject({
      category: 'schedule',
      eventId: null,
      entityType: 'game',
      entityId: id,
      payload: { gameId: id, gameTitle: 'Вежа на болоті' },
    });
    expect(await runNextSessionNudges(deps, at(NO_NEXT_SESSION_AFTER_MS + 7 * DAY))).toEqual([id]);
  });

  it('not when a session is ahead, for a oneshot, a paused, a finished game or a game without sessions', async () => {
    const gm = await createUser(db);
    const ahead = await insertGame(gm.id, { kind: 'campaign' });
    await session(ahead, at(-2 * DAY), 'done');
    await session(ahead, at(5 * DAY));
    const one = await insertGame(gm.id, { kind: 'oneshot' });
    await session(one, at(-2 * DAY), 'done');
    const paused = await insertGame(gm.id, { status: 'paused', pausedAt: at(-DAY) });
    await session(paused, at(-2 * DAY), 'done');
    const finished = await insertGame(gm.id, { status: 'finished', finishedAt: at(-DAY) });
    await session(finished, at(-2 * DAY), 'done');
    await insertGame(gm.id, { status: 'recruiting' });
    expect(await runNextSessionNudges(deps, at(0))).toEqual([]);
  });

  it('all future sessions cancelled — that is a reason too; a past unmarked session counts as the last one', async () => {
    const gm = await createUser(db);
    const id = await insertGame(gm.id, { kind: 'campaign', status: 'recruiting' });
    await session(id, at(-DAY));
    await session(id, at(6 * DAY), 'cancelled');
    expect(await runNextSessionNudges(deps, at(0))).toEqual([id]);
  });

  it('the category is off — the stamp is set, no notification; a banned GM — the same', async () => {
    const gm = await createUser(db);
    const id = await insertGame(gm.id);
    await session(id, at(-DAY), 'done');
    await db
      .insert(notificationPrefs)
      .values({
        userId: gm.id,
        site: { schedule: false },
        telegram: { schedule: false },
        reminderOffsets: [60],
      })
      .onDuplicateKeyUpdate({ set: { site: { schedule: false }, telegram: { schedule: false } } });
    const banned = await createUser(db);
    await db.update(users).set({ isBanned: true }).where(eq(users.id, banned.id));
    const other = await insertGame(banned.id);
    await session(other, at(-DAY), 'done');
    expect((await runNextSessionNudges(deps, at(0))).sort()).toEqual([id, other].sort());
    expect(await notesOf(gm.id)).toHaveLength(0);
    expect(await notesOf(banned.id)).toHaveLength(0);
    expect(await runNextSessionNudges(deps, at(HOUR))).toEqual([]);
  });
});
