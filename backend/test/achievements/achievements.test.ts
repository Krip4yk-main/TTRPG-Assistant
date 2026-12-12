import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { createApp } from '../../src/app.js';
import {
  ACHIEVEMENTS_EVERY_MS,
  awardUsers,
  runDailyAchievements,
  runRecentAchievements,
} from '../../src/achievements/award.job.js';
import { awardLimited } from '../../src/achievements/pioneers.js';
import {
  achievementSettings,
  authIdentities,
  games,
  gameSessions,
  moderationLog,
  notificationPrefs,
  notifications,
  sessionRsvp,
  telegramOutbox,
  testerReports,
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
const NOW = new Date();
const ago = (days: number) => at(NOW.getTime() - days * DAY);
let n = 0;

/** Людина зі способом входу, зареєстрована `days` діб тому. */
async function person(nick: string, days = 60, role: 'user' | 'moderator' = 'user'): Promise<User> {
  const u = await userWithAge(25, nick);
  await db
    .update(users)
    .set({ createdAt: ago(days), role })
    .where(eq(users.id, u.id));
  await db.insert(authIdentities).values({
    userId: u.id,
    provider: 'google',
    subject: `ach-${++n}`,
    displayName: nick,
  });
  return u;
}

/** Майстер, двоє гравців і `sessions` проведених сесій (по одній на добу). */
async function table(sessions: number, patch: Partial<typeof games.$inferInsert> = {}) {
  const gm = await person('gm');
  const a = await person('a');
  const b = await person('b');
  const gameId = await fx.game(gm.id, patch);
  for (const p of [a, b]) await fx.member(gameId, p.id, ago(50));
  for (let i = 0; i < sessions; i++) await fx.done(gameId, ago(40 - i), [a.id, b.id]);
  return { gm, a, b, gameId };
}

const keysOf = async (u: { id: number }) =>
  (
    await db
      .select({ key: userAchievements.key })
      .from(userAchievements)
      .where(eq(userAchievements.userId, u.id))
  )
    .map((r) => r.key)
    .sort();
const noticesOf = (u: { id: number }) =>
  db.select().from(notifications).where(eq(notifications.userId, u.id));

describe('award', () => {
  it('gives players and the GM what they earned, once, with one notification each', async () => {
    const { gm, a, b } = await table(10);
    await runDailyAchievements(deps, NOW);
    expect(await keysOf(a)).toEqual(expect.arrayContaining(['first_session', 'sessions_10']));
    expect(await keysOf(gm)).toEqual(expect.arrayContaining(['gm_first', 'gm_10']));
    expect(await keysOf(gm)).not.toContain('first_session');
    const [note, ...rest] = await noticesOf(b);
    expect(rest).toEqual([]);
    expect(note).toMatchObject({ type: 'achievement.earned', category: 'achievements' });
    // За все зігране раніше — скільки, а не перелік.
    expect(note!.payload.firstAchievements).toBe(true);

    expect([...(note!.payload.achievements ?? [])].sort()).toEqual(await keysOf(b));

    expect(await runDailyAchievements(deps, NOW)).toBe(0);
    expect(await noticesOf(b)).toHaveLength(1);
    const [row] = await db
      .select()
      .from(userAchievements)
      .where(and(eq(userAchievements.userId, a.id), eq(userAchievements.key, 'sessions_10')));
    // Дата — кінець десятої сесії, а не час підрахунку.
    expect(row!.earnedAt.getTime()).toBe(ago(31).getTime());
  });

  it('parallel runs do not duplicate anything', async () => {
    const { a } = await table(3);
    await Promise.all([1, 2, 3].map(() => awardUsers(deps, [a.id], NOW)));
    expect(await noticesOf(a)).toHaveLength(1);
  });

  it('attendance: an explicit mark wins; without it «not going» means absent', async () => {
    const { a, b, gameId } = await table(0);
    const c = await person('c');
    await fx.member(gameId, c.id, ago(50));
    // Позначок немає: a відповів «не зможу», b і c — нічого.
    const s1 = await fx.done(gameId, ago(5));
    await db.insert(sessionRsvp).values({ sessionId: s1, userId: a.id, status: 'not_going' });
    await runDailyAchievements(deps, NOW);
    expect(await keysOf(a)).not.toContain('first_session');
    expect(await keysOf(b)).toContain('first_session');
    // Явно відсутній — навіть якщо мовчав.
    const s2 = await fx.done(gameId, ago(4), [a.id, b.id], [c.id]);
    await db.insert(sessionRsvp).values({ sessionId: s2, userId: a.id, status: 'not_going' });
    await runDailyAchievements(deps, NOW);
    expect(await keysOf(a)).toContain('first_session');
  });

  it('full table: everyone is marked present — silence does not count', async () => {
    const { a, b, gameId } = await table(0);
    const more = [await person('c'), await person('d')];
    for (const p of more) await fx.member(gameId, p.id, ago(50));
    const four = [a.id, b.id, ...more.map((m) => m.id)];
    await fx.done(gameId, ago(5));
    await runDailyAchievements(deps, NOW);
    expect(await keysOf(a)).not.toContain('full_table');
    await fx.done(gameId, ago(4), four);
    await runDailyAchievements(deps, NOW);
    expect(await keysOf(a)).toContain('full_table');
  });

  it('joined after the session or left before it — not at the table; one player is not enough', async () => {
    const { gm, a, b, gameId } = await table(0);
    const late = await person('late');
    const gone = await person('gone');
    await fx.member(gameId, late.id, ago(3));
    await fx.member(gameId, gone.id, ago(50), ago(20));
    await fx.done(gameId, ago(10), [a.id, b.id]);
    const solo = await fx.game(gm.id);
    const alone = await person('alone');
    await fx.member(solo, alone.id, ago(50));
    await fx.done(solo, ago(9), [alone.id]);
    await runDailyAchievements(deps, NOW);
    for (const u of [late, gone, alone]) expect(await keysOf(u), String(u.nickname)).toEqual([]);
    expect(await keysOf(a)).toContain('first_session');
  });

  it('not played: finished before the start, or an abandoned unmarked game closed much later', async () => {
    const { a, gameId } = await table(0);
    const early = await fx.done(gameId, ago(5));
    await db
      .update(gameSessions)
      .set({ doneAt: ago(7) })
      .where(eq(gameSessions.id, early));
    const dead = await fx.done(gameId, ago(40));
    await db
      .update(gameSessions)
      .set({ doneAt: ago(1) })
      .where(eq(gameSessions.id, dead));
    await runDailyAchievements(deps, NOW);
    expect(await keysOf(a)).toEqual([]);
  });

  it('finished early: counts at once; joined after that or left before — not at the table', async () => {
    const { a, b, gameId } = await table(0);
    const late = await person('late');
    const kicked = await person('kicked');
    const start = at(NOW.getTime() - 2 * 3_600_000);
    const id = await fx.done(gameId, at(start.getTime() + 4 * 3_600_000));
    const end = at(start.getTime() + 3_600_000);
    await db.update(gameSessions).set({ doneAt: end }).where(eq(gameSessions.id, id));
    await fx.member(gameId, late.id, at(end.getTime() + 60_000));
    await fx.member(gameId, kicked.id, ago(50), at(start.getTime() + 300_000), 'kicked');
    await runDailyAchievements(deps, NOW);
    for (const u of [a, b]) expect(await keysOf(u)).toContain('first_session');
    for (const u of [late, kicked]) expect(await keysOf(u)).toEqual([]);
  });

  it('newcomers: only people whose very first session is at this table', async () => {
    const { gm, a, b, gameId } = await table(1);
    const other = await person('otherGm');
    const veteran = await person('veteran');
    const otherGame = await fx.game(other.id);
    for (const p of [veteran, b]) await fx.member(otherGame, p.id, ago(59));
    await fx.done(otherGame, ago(55), [veteran.id, b.id]);
    const more = [];
    for (const x of ['n1', 'n2', 'n3']) more.push(await person(x));
    for (const p of [veteran, ...more]) await fx.member(gameId, p.id, ago(30));
    await fx.done(gameId, ago(20), [a.id, veteran.id, ...more.map((m) => m.id)]);
    await runDailyAchievements(deps, NOW);
    // Новачки: a, n1, n2, n3 — четверо (b і veteran уже грали в іншого).
    expect(await keysOf(gm)).not.toContain('gm_newcomers_5');
    const last = await person('n4');
    await fx.member(gameId, last.id, ago(15));
    await fx.done(gameId, ago(10), [a.id, last.id]);
    await runDailyAchievements(deps, NOW);
    expect(await keysOf(gm)).toContain('gm_newcomers_5');
  });

  it('different people: fresh, unlinked, banned and deleted accounts do not count', async () => {
    const gm = await person('gm');
    const gameId = await fx.game(gm.id);
    const ps: User[] = [];
    for (let i = 0; i < 10; i++) ps.push(await person(`p${i}`));
    for (const p of ps) await fx.member(gameId, p.id, ago(50));
    await fx.done(
      gameId,
      ago(10),
      ps.map((p) => p.id),
    );
    const spoil: (() => Promise<unknown>)[] = [
      // Молодший за тиждень на мить сесії, хоч зараз і старший.
      () =>
        db
          .update(users)
          .set({ createdAt: ago(12) })
          .where(eq(users.id, ps[0]!.id)),
      () =>
        db
          .update(users)
          .set({ createdAt: ago(60), isBanned: true })
          .where(eq(users.id, ps[0]!.id)),
      () =>
        db.update(users).set({ isBanned: false, status: 'deleted' }).where(eq(users.id, ps[0]!.id)),
      () =>
        db
          .update(users)
          .set({ status: 'active' })
          .where(eq(users.id, ps[0]!.id))
          .then(() => db.delete(authIdentities).where(eq(authIdentities.userId, ps[0]!.id))),
    ];
    for (const f of spoil) {
      await f();
      await awardUsers(deps, [gm.id], NOW);
      expect(await keysOf(gm)).not.toContain('gm_players_10');
    }
    await db
      .insert(authIdentities)
      .values({ userId: ps[0]!.id, provider: 'google', subject: 'back', displayName: 'x' });
    await awardUsers(deps, [gm.id], NOW);
    expect(await keysOf(gm)).toContain('gm_players_10');
  });

  it('campaign finished with the person in it; tester report processed', async () => {
    const { gm, a, b, gameId } = await table(5);
    await db
      .update(games)
      .set({ status: 'finished', finishedAt: ago(2) })
      .where(eq(games.id, gameId));
    await db.insert(testerReports).values({
      reporterId: b.id,
      kind: 'bug',
      text: 'x',
      pageUrl: '/',
      theme: 'quest-board',
      viewportWidth: 1,
      viewportHeight: 1,
      userAgent: 'x',
      status: 'processed',
      processedAt: ago(1),
    });
    await runDailyAchievements(deps, NOW);
    expect(await keysOf(a)).toContain('campaign_end');
    expect(await keysOf(gm)).toContain('gm_campaign_end');
    expect(await keysOf(b)).toContain('tester');
  });

  it('banned, deleted and pending people get nothing', async () => {
    const { a, b, gm } = await table(2);
    await db.update(users).set({ isBanned: true }).where(eq(users.id, a.id));
    await db.update(users).set({ status: 'pending' }).where(eq(users.id, b.id));
    await runDailyAchievements(deps, NOW);
    expect(await keysOf(a)).toEqual([]);
    expect(await keysOf(b)).toEqual([]);
    expect(await keysOf(gm)).toContain('gm_first');
  });

  it('the frequent job takes only people touched recently', async () => {
    const { a, gameId } = await table(1);
    await db.update(gameSessions).set({ updatedAt: ago(2) });
    expect((await runRecentAchievements(deps, NOW, NOW)).size).toBe(0);
    await db.update(gameSessions).set({ updatedAt: NOW }).where(eq(gameSessions.gameId, gameId));
    expect((await runRecentAchievements(deps, NOW, NOW)).has(a.id)).toBe(true);
    expect(ACHIEVEMENTS_EVERY_MS).toBeLessThanOrEqual(600_000);
  });

  it('notifications: site on, Telegram off by default; the category can be turned off', async () => {
    const { a, b } = await table(1);
    await db.insert(notificationPrefs).values({
      userId: b.id,
      telegram: {},
      reminderOffsets: [],
      site: { achievements: false },
    });
    await runDailyAchievements(deps, NOW);
    expect(await noticesOf(a)).toHaveLength(1);
    expect(await noticesOf(b)).toHaveLength(0);
    expect(await keysOf(b)).toContain('first_session');
    expect(await db.select().from(telegramOutbox)).toEqual([]);
  });
});

describe('API', () => {
  it('profile block, full list, hiding; the owner and the staff still see', async () => {
    const { a, b } = await table(10);
    const mod = await person('mod', 60, 'moderator');
    await runDailyAchievements(deps, NOW);
    const profile = async (cookie?: string) =>
      (await call('get', `/api/users/${a.publicId}`, cookie)).body.achievements;
    const open = await profile();
    expect(open.total).toBe((await keysOf(a)).length);
    expect(open.pinned.length).toBeLessThanOrEqual(5);
    expect(open).not.toHaveProperty('hidden');
    expect(open.pinned[0]).not.toHaveProperty('rarity'); // замало людей
    // Іншим — лише день, без точного часу.
    for (const p of open.pinned) expect(p.earnedAt).toMatch(/T12:00:00/);

    const put = await call('put', '/api/me/achievements/settings', a.cookie, { visible: false });
    expect(put.status).toBe(200);
    expect(put.body.visible).toBe(false);
    expect(await profile()).toBeUndefined();
    expect(await profile(b.cookie)).toBeUndefined();
    expect((await profile(a.cookie)).hidden).toBe(true);
    expect((await profile(mod.cookie)).hidden).toBe(true);
    const list = (c?: string) => call('get', `/api/users/${a.publicId}/achievements`, c);
    expect((await list(b.cookie)).status).toBe(404);
    expect((await list()).status).toBe(404);
    expect((await list(a.cookie)).body.items.length).toBe(open.total);
    expect((await call('get', '/api/users/nobody/achievements')).status).toBe(404);
  });

  it('mine: progress without hidden ones, next year step only; pins and frame are checked', async () => {
    const { a } = await table(4);
    await runDailyAchievements(deps, NOW);
    const me = (await call('get', '/api/me/achievements', a.cookie)).body;
    const progress = new Map(
      me.progress.map((p: { key: string; have: number }) => [p.key, p.have]),
    );
    expect(progress.get('sessions_10')).toBe(4);
    expect(progress.has('nat_20')).toBe(false);
    expect([...progress.keys()].filter((k) => String(k).startsWith('years'))).toEqual(['years_1']);
    expect(progress.has('first_session')).toBe(false);
    const put = (body: object) => call('put', '/api/me/achievements/settings', a.cookie, body);
    expect((await put({ pins: ['sessions_150'] })).status).toBe(400);
    expect((await put({ frame: 'sessions_150' })).status).toBe(400);
    expect((await put({ frame: 'first_session' })).status).toBe(400);
    expect((await put({ x: 1 })).status).toBe(400);
    const ok = await put({ pins: ['first_session', 'first_session'] });
    expect(ok.body.pins).toEqual(['first_session']);
    const shown = (await call('get', `/api/users/${a.publicId}`)).body.achievements;
    expect(shown.pinned.map((p: { key: string }) => p.key)).toEqual(['first_session']);
    await db.insert(userAchievements).values({ userId: a.id, key: 'sessions_150', earnedAt: NOW });
    expect((await put({ frame: 'sessions_150' })).body.frame).toBe('sessions_150');
    expect((await call('get', `/api/users/${a.publicId}`)).body.achievements.frame).toBe(
      'sessions_150',
    );
    expect((await call('get', '/api/me/achievements')).status).toBe(401);
  });

  it('years: one badge, the highest step', async () => {
    const { a } = await table(1);
    for (const key of ['years_1', 'years_2', 'years_3']) {
      await db.insert(userAchievements).values({ userId: a.id, key, earnedAt: ago(1) });
    }
    const { items } = (await call('get', '/api/me/achievements', a.cookie)).body;
    expect(items.map((i: { key: string }) => i.key)).toEqual(['years_3']);
    // Вітрина веде за найвищим ступенем; іншим дати року не видно (вона — дата реєстрації).
    await db.insert(achievementSettings).values({ userId: a.id, pins: ['years_1'] });
    const { pinned } = (await call('get', `/api/users/${a.publicId}`)).body.achievements;
    expect(pinned.map((p: { key: string }) => p.key)).toEqual(['years_3']);
    expect(pinned[0]).not.toHaveProperty('earnedAt');
    const put = await call('put', '/api/me/achievements/settings', a.cookie, {
      pins: ['years_2', 'years_3'],
    });
    expect(put.body.pins).toEqual(['years_3']);
  });

  it('rarity: the share among people who played, shown from 20 people', async () => {
    for (let i = 0; i < 20; i++) {
      const p = await person(`r${i}`);
      await db
        .insert(userAchievements)
        .values({ userId: p.id, key: 'first_session', earnedAt: NOW });
      if (i < 3)
        await db.insert(userAchievements).values({ userId: p.id, key: 'nat_20', earnedAt: NOW });
    }
    const [one] = await db
      .select()
      .from(userAchievements)
      .where(eq(userAchievements.key, 'nat_20'));
    const [u] = await db.select().from(users).where(eq(users.id, one!.userId));
    const { pinned } = (await call('get', `/api/users/${u!.publicId}`)).body.achievements;
    const rarity = new Map(pinned.map((p: { key: string; rarity: number }) => [p.key, p.rarity]));
    expect(rarity.get('first_session')).toBe(100);
    expect(rarity.get('nat_20')).toBe(15);
  });

  it('revoke: staff by rank, logged, not earned again, frame off; restore gives it back', async () => {
    const { a, b } = await table(10);
    const mod = await person('mod', 60, 'moderator');
    const mod2 = await person('mod2', 60, 'moderator');
    await runDailyAchievements(deps, NOW);
    const path = (u: User, key: string, what: string) =>
      `/api/admin/users/${u.publicId}/achievements/${key}/${what}`;
    expect(
      (await call('post', path(a, 'sessions_10', 'revoke'), b.cookie, { reason: 'x' })).status,
    ).toBe(403);
    expect((await call('post', path(a, 'sessions_10', 'revoke'), mod.cookie, {})).status).toBe(400);
    expect(
      (await call('post', path(a, 'sessions_150', 'revoke'), mod.cookie, { reason: 'x' })).status,
    ).toBe(404);
    expect(
      (await call('post', path(mod2, 'sessions_10', 'revoke'), mod.cookie, { reason: 'x' })).status,
    ).toBe(403);
    const res = await call('post', path(a, 'sessions_10', 'revoke'), mod.cookie, {
      reason: 'накрутка',
    });
    expect(res.status).toBe(200);
    expect(res.body.find((r: { key: string }) => r.key === 'sessions_10').revokedAt).not.toBeNull();
    const mine = async () => (await call('get', '/api/me/achievements', a.cookie)).body;
    expect((await mine()).items.some((i: { key: string }) => i.key === 'sessions_10')).toBe(false);
    expect((await mine()).progress.some((i: { key: string }) => i.key === 'sessions_10')).toBe(
      false,
    );
    await runDailyAchievements(deps, NOW);
    expect((await mine()).items.some((i: { key: string }) => i.key === 'sessions_10')).toBe(false);
    const log = await db.select().from(moderationLog);
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({
      action: 'achievement.revoke',
      reason: 'накрутка',
      targetId: a.id,
    });
    await call('post', path(a, 'sessions_10', 'restore'), mod.cookie);
    expect((await mine()).items.some((i: { key: string }) => i.key === 'sessions_10')).toBe(true);
  });

  it('erasing removes achievements and settings', async () => {
    const { a } = await table(2);
    await runDailyAchievements(deps, NOW);
    await call('put', '/api/me/achievements/settings', a.cookie, { visible: false });
    await eraseAccount(deps, a.id);
    expect(await keysOf(a)).toEqual([]);
    expect(await db.select().from(achievementSettings)).toEqual([]);
  });
});

describe('first on the site', () => {
  /** Людина з рядком `key`, здобутим `days` діб тому. */
  async function earned(nick: string, key: string, days: number) {
    const p = await person(nick);
    await db.insert(userAchievements).values({ userId: p.id, key, earnedAt: ago(days) });
    return p;
  }
  const holders = async (key: string) =>
    (await db.select().from(userAchievements).where(eq(userAchievements.key, key)))
      .filter((r) => r.revokedAt === null)
      .map((r) => r.userId)
      .sort((x, y) => x - y);

  it('the first session and the first place come in one notification', async () => {
    const { gm, a } = await table(1);
    await runDailyAchievements(deps, NOW);
    expect(await keysOf(gm)).toEqual(expect.arrayContaining(['gm_first', 'pioneer_gm']));
    expect(await keysOf(a)).toEqual(expect.arrayContaining(['first_session', 'pioneer_player']));
    const notes = await noticesOf(a);
    expect(notes).toHaveLength(1);
    expect(notes[0]!.payload.achievements).toEqual(
      expect.arrayContaining(['first_session', 'pioneer_player']),
    );
    const [row] = await db
      .select()
      .from(userAchievements)
      .where(and(eq(userAchievements.userId, gm.id), eq(userAchievements.key, 'pioneer_gm')));
    // Мить здобуття — та сама, що й першої проведеної сесії.
    const [first] = await db
      .select()
      .from(userAchievements)
      .where(and(eq(userAchievements.userId, gm.id), eq(userAchievements.key, 'gm_first')));
    expect(row!.earnedAt.getTime()).toBe(first!.earnedAt.getTime());
  });

  it('ten GMs by the time of the first session; banned skipped; a revoked place goes on', async () => {
    // Пізніші за часом мають менші номери: черга — за часом, а не за номером.
    const gms: User[] = [];
    for (let i = 0; i < 12; i++) gms.push(await earned(`g${i}`, 'gm_first', 30 - i));
    await db.update(users).set({ isBanned: true }).where(eq(users.id, gms[2]!.id));
    const got = await awardLimited(deps, NOW);
    expect(got.size).toBe(10);
    const ten = [0, 1, 3, 4, 5, 6, 7, 8, 9, 10].map((i) => gms[i]!.id).sort((x, y) => x - y);
    expect(await holders('pioneer_gm')).toEqual(ten);
    expect(await keysOf(gms[11]!)).not.toContain('pioneer_gm');
    expect(await noticesOf(gms[0]!)).toHaveLength(1);
    // Повтор нічого не дає.
    expect((await awardLimited(deps, NOW)).size).toBe(0);
    // Відкликали (накрутка) — місце переходить далі, а відкликаному не повертається.
    await db
      .update(userAchievements)
      .set({ revokedAt: NOW })
      .where(and(eq(userAchievements.userId, gms[0]!.id), eq(userAchievements.key, 'pioneer_gm')));
    expect([...(await awardLimited(deps, NOW)).keys()]).toEqual([gms[11]!.id]);
    expect(await holders('pioneer_gm')).not.toContain(gms[0]!.id);
    // Гравцям — окремі місця.
    expect(await holders('pioneer_player')).toEqual([]);
  });

  it('forty players; then it is gone from the progress of others', async () => {
    const ps: User[] = [];
    for (let i = 0; i < 41; i++) ps.push(await earned(`p${i}`, 'first_session', 60 - i));
    const before = (await call('get', '/api/me/achievements', ps[40]!.cookie)).body;
    expect(before.progress.find((p: { key: string }) => p.key === 'pioneer_gm')).toEqual({
      key: 'pioneer_gm',
      have: 0,
      left: 10,
    });
    expect(before.progress.find((p: { key: string }) => p.key === 'pioneer_player')?.left).toBe(40);
    expect((await awardLimited(deps, NOW)).size).toBe(40);
    expect(await keysOf(ps[40]!)).not.toContain('pioneer_player');
    const after = (await call('get', '/api/me/achievements', ps[40]!.cookie)).body;
    expect(after.progress.some((p: { key: string }) => p.key === 'pioneer_player')).toBe(false);
    // Звичайні ачівки місця не мають.
    expect(after.progress.find((p: { key: string }) => p.key === 'sessions_10')).not.toHaveProperty(
      'left',
    );
  });

  it('parallel passes do not give more than the places', async () => {
    for (let i = 0; i < 14; i++) await earned(`q${i}`, 'gm_first', 20 - i);
    await Promise.all([1, 2, 3].map(() => awardLimited(deps, NOW)));
    expect(await holders('pioneer_gm')).toHaveLength(10);
  });
});
