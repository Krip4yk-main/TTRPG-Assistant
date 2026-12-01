import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { createApp } from '../../src/app.js';
import { announcePlayAgain, PLAY_AGAIN_JOB } from '../../src/chronicle/play-again.service.js';
import { runYearRecap } from '../../src/chronicle/year-recap.job.js';
import {
  games,
  gameMembers,
  gameSessions,
  gameBans,
  gmBlacklist,
  jobs,
  notifications,
  playAgain,
  sessionRsvp,
  userAchievements,
  users,
} from '../../src/db/schema/index.js';
import { eraseAccount } from '../../src/users/users.service.js';
import { closeDeps, resetDb, testDeps } from '../helpers.js';
import { harness } from '../games/fixtures.js';
import { at, DAY, ratingFixtures } from '../ratings/fixtures.js';

const deps = await testDeps();
const { db, redis } = deps;
const app = createApp(deps);
const { userWithAge, call } = harness(deps, app);
const fx = ratingFixtures(db);

beforeEach(async () => {
  await redis.flushdb();
  await resetDb(db);
});
afterAll(async () => {
  await redis.flushdb();
  await closeDeps(deps);
});

type User = Awaited<ReturnType<typeof userWithAge>>;
const utc = (iso: string) => at(Date.parse(iso));

async function table(patch: Partial<typeof games.$inferInsert> = {}) {
  const gm = await userWithAge(30, 'Майстер');
  const a = await userWithAge(25, 'Перший');
  const b = await userWithAge(25, 'Другий');
  const gameId = await fx.game(gm.id, patch);
  for (const p of [a, b]) await fx.member(gameId, p.id, utc('2024-01-01T00:00:00Z'));
  return { gm, a, b, gameId };
}
const book = async (u: User, year?: number) =>
  (await call('get', `/api/me/chronicle${year ? `?year=${year}` : ''}`, u.cookie)).body;

describe('chronicle', () => {
  it('years in the person zone; newest year by default; only sessions the person was at', async () => {
    const { gm, a, b, gameId } = await table();
    // 23:30 UTC 31 грудня — у Києві вже 2026 рік.
    await fx.done(gameId, utc('2026-01-01T01:30:00Z'), [a.id, b.id]);
    const missed = await fx.done(gameId, utc('2025-06-10T20:00:00Z'), [a.id], [b.id]);
    const said = await fx.done(gameId, utc('2025-07-10T20:00:00Z'));
    await db.insert(sessionRsvp).values({ sessionId: said, userId: b.id, status: 'not_going' });

    const mine = await book(a);
    expect(mine.years).toEqual([2025]);
    await db
      .update(gameSessions)
      .set({ startsAt: utc('2025-12-31T22:30:00Z') })
      .where(eq(gameSessions.durationMinutes, 240));
    const moved = await book(a);
    expect(moved.years).toEqual([2026]);
    await db.delete(gameSessions);

    await fx.done(gameId, utc('2026-03-01T20:00:00Z'), [a.id, b.id]);
    await fx.done(gameId, utc('2025-03-01T20:00:00Z'), [a.id], [b.id]);
    const of = await book(a);
    expect([of.years, of.year, of.sessions.length]).toEqual([[2026, 2025], 2026, 1]);
    expect((await book(a, 2025)).recap).toMatchObject({ year: 2025, played: 1, led: 0, people: 1 });
    expect((await book(b)).years).toEqual([2026]);
    expect((await book(b, 2025)).recap).toBeNull();
    expect((await book(gm, 2025)).recap).toMatchObject({ led: 1, played: 0, people: 1 });
    expect(missed).toBeGreaterThan(0);
  });

  it('the recap: games, hours, systems, people, months, the top game, achievements', async () => {
    const { gm, a, b, gameId } = await table();
    const other = await fx.game(gm.id, { title: 'Друга', systemId: null, systemOther: 'Домашня' });
    await fx.member(other, a.id, utc('2024-01-01T00:00:00Z'));
    await fx.done(gameId, utc('2025-03-01T20:00:00Z'), [a.id, b.id]);
    await fx.done(gameId, utc('2025-03-08T20:00:00Z'), [a.id, b.id]);
    await fx.done(other, utc('2025-05-01T20:00:00Z'), [a.id]);
    await db.insert(userAchievements).values([
      { userId: a.id, key: 'first_session', earnedAt: utc('2025-03-01T20:00:00Z') },
      { userId: a.id, key: 'nat_20', earnedAt: utc('2024-03-01T20:00:00Z') },
    ]);
    const { recap, sessions } = await book(a);
    expect(recap).toMatchObject({
      played: 3,
      minutes: 3 * 240,
      games: 2,
      people: 2,
      topGame: { gameId, sessions: 2 },
      achievements: ['first_session'],
    });
    expect(recap.months.slice(0, 5)).toEqual([0, 0, 2, 0, 1]);
    expect(recap.systems.map((s: { sessions: number }) => s.sessions)).toEqual([2, 1]);
    expect(recap.systems[1].name).toBe('Домашня');
    expect(sessions.at(-1)).toMatchObject({ achievements: ['first_session'], role: 'player' });
    expect(sessions[0].gm.nickname).toBe('Майстер');
  });

  it('the summary is for the GM and a current member only; a deleted GM is nameless', async () => {
    const { gm, a, b, gameId } = await table();
    const id = await fx.done(gameId, utc('2025-03-01T20:00:00Z'), [a.id, b.id]);
    await db.update(gameSessions).set({ summary: 'Дракон утік' }).where(eq(gameSessions.id, id));
    await db
      .update(gameMembers)
      .set({ leftAt: utc('2025-05-01T00:00:00Z') })
      .where(eq(gameMembers.userId, b.id));
    const summary = async (u: User) => (await book(u)).sessions[0].summary;
    expect(await summary(a)).toBe('Дракон утік');
    expect(await summary(gm)).toBe('Дракон утік');
    expect(await summary(b)).toBeNull();
    await db.update(users).set({ status: 'deleted' }).where(eq(users.id, gm.id));
    expect((await book(a)).sessions[0].gm.nickname).toBeNull();
  });

  it('empty for a newcomer; private; the year is validated', async () => {
    const u = await userWithAge(25);
    expect(await book(u)).toEqual({ years: [], year: null, recap: null, sessions: [] });
    expect((await call('get', '/api/me/chronicle')).status).toBe(401);
    expect((await call('get', '/api/me/chronicle?year=x', u.cookie)).status).toBe(400);
  });

  it('«your year» comes once from 20 December to those who played', async () => {
    const { gm, a, b, gameId } = await table();
    await fx.done(gameId, utc('2026-03-01T20:00:00Z'), [a.id, b.id]);
    await userWithAge(25, 'Новачок');
    expect(await runYearRecap(deps, utc('2026-12-19T10:20:00Z'))).toBe(0);
    expect(await runYearRecap(deps, utc('2026-12-21T10:20:00Z'))).toBe(3);
    // Видалене сповіщення вдруге не приходить.
    const [first] = await db.select().from(notifications);
    await db.delete(notifications).where(eq(notifications.id, first!.id));
    expect(await runYearRecap(deps, utc('2026-12-22T10:20:00Z'))).toBe(0);
    await db.update(users).set({ recapYear: null });
    await db.delete(notifications);
    expect(await runYearRecap(deps, utc('2026-12-22T10:20:00Z'))).toBe(3);
    const [n] = await db.select().from(notifications).where(eq(notifications.userId, a.id));
    expect(n).toMatchObject({
      type: 'year.recap',
      category: 'achievements',
      payload: { year: 2026 },
    });
    expect(gm.id).toBeGreaterThan(0);
  });
});

describe('play again', () => {
  const path = (id: number) => `/api/games/${id}/play-again`;

  async function finished() {
    const t = await table();
    await fx.done(t.gameId, utc('2025-03-01T20:00:00Z'), [t.a.id], [t.b.id]);
    await db
      .update(games)
      .set({ status: 'finished', finishedAt: utc('2025-04-01T00:00:00Z') })
      .where(eq(games.id, t.gameId));
    return t;
  }

  it('only those who played, only a finished game; the GM sees who; a wish can be taken back', async () => {
    const { gm, a, b, gameId } = await finished();
    const view = async (u: User) => (await call('get', path(gameId), u.cookie)).body;
    expect(await view(a)).toEqual({ canWish: true, wished: false });
    expect(await view(b)).toEqual({ canWish: false, wished: false });
    expect((await call('put', path(gameId), b.cookie)).status).toBe(403);
    expect((await call('put', path(gameId), gm.cookie)).status).toBe(403);
    expect((await call('put', path(gameId), a.cookie)).body.wished).toBe(true);
    await call('put', path(gameId), a.cookie);
    expect((await view(gm)).wishers.map((w: { nickname: string }) => w.nickname)).toEqual([
      'Перший',
    ]);
    expect(await view(a)).not.toHaveProperty('wishers');
    expect((await call('get', path(gameId))).status).toBe(401);

    // Заблокував — майстру не показуємо.
    await db.insert(gmBlacklist).values({ gmUserId: a.id, userId: gm.id });
    expect((await view(gm)).wishers).toEqual([]);
    await db.delete(gmBlacklist);
    // Бан у грі — ні бажання, ні показу.
    await db.insert(gameBans).values({ gameId, userId: a.id });
    expect((await view(gm)).wishers).toEqual([]);
    expect((await view(a)).canWish).toBe(false);
    await db.delete(gameBans);
    await call('delete', path(gameId), a.cookie);
    expect((await view(gm)).wishers).toEqual([]);

    await db.update(games).set({ status: 'started' }).where(eq(games.id, gameId));
    expect((await call('get', path(gameId), a.cookie)).status).toBe(404);
  });

  it('publishing a copy tells the wishers once; blocked, banned and too young are not told', async () => {
    const { gm, a, b, gameId } = await finished();
    const c = await userWithAge(25, 'Третій');
    const young = await userWithAge(16, 'Юний');
    const all = [a, b, c, young];
    for (const p of all) await db.insert(playAgain).values({ userId: p.id, gameId });
    await db.insert(gmBlacklist).values({ gmUserId: gm.id, userId: b.id });
    await db.update(users).set({ isBanned: true }).where(eq(users.id, c.id));
    const publish = async (patch: object) => {
      const copy = (await call('post', `/api/games/${gameId}/clone`, gm.cookie)).body;
      const startsAt = new Date(
        Math.ceil((Date.now() + 5 * DAY) / 3_600_000) * 3_600_000,
      ).toISOString();
      const p = await call('patch', `/api/games/${copy.id}`, gm.cookie, { startsAt, ...patch });
      expect(p.status).toBe(200);
      const r = await call('post', `/api/games/${copy.id}/publish`, gm.cookie);
      expect(r.status).toBe(200);
      const [job] = await db.select().from(jobs).where(eq(jobs.type, PLAY_AGAIN_JOB));
      expect(job!.payload).toEqual({ gameId: copy.id });
      await db.delete(jobs);
      await Promise.all([announcePlayAgain(deps, copy.id), announcePlayAgain(deps, copy.id)]);
      return copy.id as number;
    };
    const told = async () =>
      (await db.select().from(notifications).where(eq(notifications.type, 'game.play_again'))).map(
        (n) => [n.userId, n.payload.gameId],
      );
    const adult = await publish({ ageRating: '18+' });
    expect(await told()).toEqual([[a.id, adult]]);
    const open = await publish({ ageRating: 'none' });
    // Перший уже знає; юному ця підходить.
    expect(await told()).toEqual([
      [a.id, adult],
      [young.id, open],
    ]);
    // Здійснене бажання — не «хочу ще»; натиснути знову можна.
    const mine = async () => (await call('get', path(gameId), a.cookie)).body.wished;
    expect(await mine()).toBe(false);
    await call('put', path(gameId), a.cookie);
    expect(await mine()).toBe(true);
    await db.update(games).set({ closedByAdmin: true }).where(eq(games.id, gameId));
    expect((await call('get', path(gameId), a.cookie)).status).toBe(404);
  });

  it('erasing removes wishes', async () => {
    const { a, gameId } = await finished();
    await call('put', path(gameId), a.cookie);
    await eraseAccount(deps, a.id);
    expect(await db.select().from(playAgain)).toEqual([]);
  });
});
