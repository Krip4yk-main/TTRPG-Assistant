import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { fixOneshotDates } from '../../src/cli/fix-oneshot-dates.js';
import {
  gameSessions,
  games,
  gameSystems,
  genres,
  sessionRsvp,
} from '../../src/db/schema/index.js';
import { closeDeps, createUser, resetDb, testDeps } from '../helpers.js';

const deps = await testDeps();
const { db } = deps;

beforeEach(() => resetDb(db));
afterAll(() => closeDeps(deps));

const OLD = new Date('2027-03-18T17:00:00Z');
const NEW = new Date('2027-03-25T16:00:00Z');

async function oneshot(
  game: Partial<typeof games.$inferInsert> = {},
  session: Partial<typeof gameSessions.$inferInsert> | null = {},
): Promise<{ gameId: number; sessionId: number | null }> {
  const gm = await createUser(db, { nickname: null });
  const [sys] = await db.select({ id: gameSystems.id }).from(gameSystems).limit(1);
  const [gen] = await db.select({ id: genres.id }).from(genres).limit(1);
  const [g] = await db
    .insert(games)
    .values({
      gmUserId: gm.id,
      title: 'Ваншот',
      description: '',
      systemId: sys!.id,
      genreId: gen!.id,
      format: 'online',
      kind: 'oneshot',
      startsAt: OLD,
      durationMinutes: 240,
      recurrence: 'none',
      weekdays: [],
      timezone: 'Europe/Kyiv',
      minPlayers: 1,
      maxPlayers: 5,
      status: 'recruiting',
      publishedAt: new Date(),
      ...game,
    })
    .$returningId();
  if (session === null) return { gameId: g!.id, sessionId: null };
  const [s] = await db
    .insert(gameSessions)
    .values({
      gameId: g!.id,
      startsAt: NEW,
      durationMinutes: 180,
      startWindowMinutes: 60,
      origin: 'rule',
      ruleStartsAt: OLD,
      rescheduled: true,
      ...session,
    })
    .$returningId();
  return { gameId: g!.id, sessionId: s!.id };
}

const gameRow = async (id: number) => (await db.select().from(games).where(eq(games.id, id)))[0]!;
const sessionRow = async (id: number) =>
  (await db.select().from(gameSessions).where(eq(gameSessions.id, id)))[0]!;

describe('fixOneshotDates', () => {
  it('report-only changes nothing and lists was/will', async () => {
    const { gameId, sessionId } = await oneshot();
    const { fixes, failed } = await fixOneshotDates(db, { apply: false });
    expect(failed).toEqual([]);
    expect(fixes).toHaveLength(1);
    expect(fixes[0]).toMatchObject({
      gameId,
      sessionId,
      was: { startsAt: OLD, durationMinutes: 240, startWindowMinutes: null, ruleStartsAt: OLD },
      will: { startsAt: NEW, durationMinutes: 180, startWindowMinutes: 60, ruleStartsAt: NEW },
    });
    expect((await gameRow(gameId)).startsAt).toEqual(OLD);
    expect((await sessionRow(sessionId!)).ruleStartsAt).toEqual(OLD);
  });

  it('apply: game and slot follow the session; RSVP and updatedAt untouched; second run is a no-op', async () => {
    const { gameId, sessionId } = await oneshot();
    const p = await createUser(db, { nickname: null });
    await db.insert(sessionRsvp).values({ sessionId: sessionId!, userId: p.id, status: 'going' });
    const g0 = await gameRow(gameId);
    const s0 = await sessionRow(sessionId!);
    const first = await fixOneshotDates(db, { apply: true });
    expect(first.fixes).toHaveLength(1);
    const g1 = await gameRow(gameId);
    expect(g1).toMatchObject({ startsAt: NEW, durationMinutes: 180, startWindowMinutes: 60 });
    expect(g1.updatedAt).toEqual(g0.updatedAt);
    const s1 = await sessionRow(sessionId!);
    expect(s1).toMatchObject({ ruleStartsAt: NEW, startsAt: NEW, status: 'scheduled' });
    expect(s1.updatedAt).toEqual(s0.updatedAt);
    expect(await db.select().from(sessionRsvp)).toHaveLength(1);
    const second = await fixOneshotDates(db, { apply: true });
    expect(second).toEqual({ fixes: [], failed: [] });
  });

  it('only the slot (rule_starts_at) differs → still fixed', async () => {
    const { sessionId } = await oneshot(
      { startsAt: NEW, durationMinutes: 180, startWindowMinutes: 60 },
      {},
    );
    const { fixes } = await fixOneshotDates(db, { apply: true });
    expect(fixes).toHaveLength(1);
    expect((await sessionRow(sessionId!)).ruleStartsAt).toEqual(NEW);
  });

  it('skips: not rescheduled, campaign, finished/cancelled game, no/two/done sessions, in sync', async () => {
    const notMoved = await oneshot({}, { rescheduled: false });
    const campaign = await oneshot({ kind: 'campaign' });
    const finished = await oneshot({ status: 'finished' });
    const cancelled = await oneshot({ status: 'cancelled' });
    const none = await oneshot({}, null);
    const cancelledSession = await oneshot({}, { status: 'cancelled', cancelReason: 'x' });
    const two = await oneshot();
    await db.insert(gameSessions).values({
      gameId: two.gameId,
      startsAt: new Date('2027-04-01T16:00:00Z'),
      durationMinutes: 180,
      origin: 'manual',
      ruleStartsAt: null,
    });
    const hasDone = await oneshot();
    await db.insert(gameSessions).values({
      gameId: hasDone.gameId,
      startsAt: new Date('2027-03-01T16:00:00Z'),
      durationMinutes: 180,
      origin: 'manual',
      ruleStartsAt: null,
      status: 'done',
    });
    const inSync = await oneshot(
      { startsAt: NEW, durationMinutes: 180, startWindowMinutes: 60 },
      { ruleStartsAt: NEW },
    );
    const { fixes, failed } = await fixOneshotDates(db, { apply: true });
    expect(fixes).toEqual([]);
    expect(failed).toEqual([]);
    for (const x of [notMoved, campaign, finished, cancelled, cancelledSession, two, hasDone]) {
      expect((await gameRow(x.gameId)).startsAt).toEqual(OLD);
    }
    expect((await gameRow(none.gameId)).startsAt).toEqual(OLD);
    expect((await gameRow(inSync.gameId)).startsAt).toEqual(NEW);
  });

  it('a failing game is reported and does not stop the others', async () => {
    const bad = await oneshot();
    // Зайнятий слот: інша (скасована) сесія вже має rule_starts_at = NEW (UNIQUE).
    await db.insert(gameSessions).values({
      gameId: bad.gameId,
      startsAt: new Date('2027-02-01T16:00:00Z'),
      durationMinutes: 180,
      origin: 'manual',
      ruleStartsAt: NEW,
      status: 'cancelled',
    });
    const good = await oneshot();
    const { fixes, failed } = await fixOneshotDates(db, { apply: true });
    expect(failed.map((f) => f.gameId)).toEqual([bad.gameId]);
    expect(fixes.map((f) => f.gameId)).toEqual([good.gameId]);
    expect((await gameRow(bad.gameId)).startsAt).toEqual(OLD);
    expect((await gameRow(good.gameId)).startsAt).toEqual(NEW);
  });
});
