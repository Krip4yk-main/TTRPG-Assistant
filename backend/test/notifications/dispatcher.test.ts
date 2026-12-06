import { readFileSync } from 'node:fs';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DrizzleQueryError, asc, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import { toZoned, zonedToUtc } from '@nri/shared';
import { createApp } from '../../src/app.js';
import {
  events,
  gameApplications,
  games,
  gameSessions,
  genres,
  jobs,
  notifications,
  users,
} from '../../src/db/schema/index.js';
import { logEvent } from '../../src/events/events.service.js';
import { registerJobs } from '../../src/jobs/index.js';
import { ensureRecurring, resetRegistry } from '../../src/jobs/registry.js';
import { runDueJobs } from '../../src/jobs/worker.js';
import { DISPATCH_JOB, dispatchEvents, dispatchHooks } from '../../src/notifications/dispatcher.js';
import type { RealtimeHub } from '../../src/realtime/socket.js';
import { closeDeps, resetDb, testDeps } from '../helpers.js';
import { harness } from '../games/fixtures.js';
import { ratingFixtures } from '../ratings/fixtures.js';
import { logger } from '../../src/lib/logger.js';

const deps = await testDeps();
const { db, redis } = deps;
const app = createApp(deps);
const { userWithAge, call, createGame } = harness(deps, app);

const emitted: { userId: number; event: string; payload: unknown }[] = [];
deps.realtime = {
  // Лише сповіщення: пінги `game.changed` (Task 6) тут не перевіряються.
  toUser: (userId, event, payload) =>
    void (event === 'notification.new' && emitted.push({ userId, event, payload })),
  toRoom: () => {},
  disconnectUser: () => {},
  disconnectSession: () => {},
  joinRoom: () => {},
  leaveRoom: () => {},
  closeRoom: () => {},
  revalidateSockets: async () => 0,
  emitHealth: () => {},
  close: async () => {},
} satisfies RealtimeHub;

beforeEach(async () => {
  emitted.length = 0;
  await redis.flushdb();
  await resetDb(db);
});
afterAll(async () => {
  await redis.flushdb();
  await closeDeps(deps);
});

const DAY = 86_400_000;
const TZ = 'Europe/Kyiv';
const APPLY = { warningsAccepted: true, answers: [] as string[] };
const LEAVE = { noteForGm: 'Не встигаю за розкладом' };

function kyivAt(daysAhead: number, hour = 19) {
  const z = toZoned(new Date(Date.now() + daysAhead * DAY), TZ);
  const start = zonedToUtc({ year: z.year, month: z.month, day: z.day, hour, minute: 0 }, TZ);
  return { startsAt: start.toISOString(), weekday: z.weekday };
}

type User = Awaited<ReturnType<typeof userWithAge>>;

async function apply(gameId: number, p: User): Promise<number> {
  const a = await call('post', `/api/games/${gameId}/applications`, p.cookie, APPLY);
  if (a.status !== 201) throw new Error(`apply ${a.status} ${JSON.stringify(a.body)}`);
  return a.body.id as number;
}

async function join(gm: User, gameId: number, p: User): Promise<void> {
  const id = await apply(gameId, p);
  const ok = await call('post', `/api/applications/${id}/approve`, gm.cookie);
  if (ok.status !== 200) throw new Error(`approve ${ok.status} ${JSON.stringify(ok.body)}`);
}

async function ok(res: Promise<{ status: number; body: unknown }>, status = 200) {
  const r = await res;
  if (r.status !== status) throw new Error(`${r.status} ${JSON.stringify(r.body)}`);
  return r;
}

/**
 * Щотижнева кампанія (перша сесія через 2 доби): майстер, два активні учасники, колишній
 * учасник і сторонній. Усі події налаштування вже оброблено.
 */
async function party(patch: Record<string, unknown> = {}) {
  const gm = await userWithAge(30, 'Майстер');
  const first = kyivAt(2);
  const gameId = await createGame(
    gm.cookie,
    { startsAt: first.startsAt, weekdays: [first.weekday], ...patch },
    true,
  );
  const p1 = await userWithAge(25, 'Перший');
  const p2 = await userWithAge(25, 'Другий');
  const former = await userWithAge(25, 'Колишній');
  const stranger = await userWithAge(25, 'Сторонній');
  for (const p of [p1, p2, former]) await join(gm, gameId, p);
  await ok(call('post', `/api/games/${gameId}/leave`, former.cookie, LEAVE), 204);
  await dispatchEvents(deps);
  emitted.length = 0;
  return { gm, gameId, p1, p2, former, stranger, first };
}

/** Обробляє черговий outbox і повертає отримувачів сповіщень типу `type` (за зростанням). */
async function notifiedOf(type: string): Promise<number[]> {
  await dispatchEvents(deps);
  const rows = await db
    .select({ userId: notifications.userId })
    .from(notifications)
    .where(eq(notifications.type, type));
  return rows.map((r) => r.userId).sort((a, b) => a - b);
}

const ids = (...us: User[]) => us.map((u) => u.id).sort((a, b) => a - b);

async function one(type: string) {
  const [row] = await db.select().from(notifications).where(eq(notifications.type, type));
  return row!;
}

const sessionsOf = (gameId: number) =>
  db
    .select()
    .from(gameSessions)
    .where(eq(gameSessions.gameId, gameId))
    .orderBy(asc(gameSessions.startsAt));

describe('banned people', () => {
  it('get no event notifications', async () => {
    const { gm, gameId, p1, p2 } = await party();
    await db.update(users).set({ isBanned: true }).where(eq(users.id, p1.id));
    await ok(call('post', `/api/games/${gameId}/start`, gm.cookie));
    expect(await notifiedOf('game.started')).toEqual([p2.id]);
  });
});

describe('recipients: applications', () => {
  it('created/withdrawn → GM; approved/rejected → applicant; never the actor', async () => {
    const gm = await userWithAge(30, 'Майстер');
    const gameId = await createGame(gm.cookie, {}, true);
    const a = await userWithAge(25, 'Аня');
    const b = await userWithAge(25, 'Богдан');
    const c = await userWithAge(25, 'Віра');
    const appA = await apply(gameId, a);
    const appB = await apply(gameId, b);
    const appC = await apply(gameId, c);
    expect(await notifiedOf('application.created')).toEqual(ids(gm, gm, gm));
    await ok(call('post', `/api/applications/${appA}/approve`, gm.cookie));
    await ok(call('post', `/api/applications/${appB}/reject`, gm.cookie));
    // Не «швидке» відкликання (< 2 хв майстра не сповіщає — applications-hardening.test.ts).
    await db
      .update(gameApplications)
      .set({ createdAt: new Date(Date.now() - 3 * 60_000) })
      .where(eq(gameApplications.id, appC));
    await ok(call('delete', `/api/applications/${appC}`, c.cookie));
    expect(await notifiedOf('application.approved')).toEqual(ids(a));
    expect(await notifiedOf('application.rejected')).toEqual(ids(b));
    expect(await notifiedOf('application.withdrawn')).toEqual(ids(gm));

    const created = await one('application.created');
    expect(created).toMatchObject({ category: 'applications', entityType: 'application' });
    expect(created.payload).toEqual({
      gameId,
      gameTitle: 'Прокляття Страда',
      applicationId: appA,
      actor: { publicId: a.publicId, nickname: 'Аня' },
    });
    const approved = await one('application.approved');
    expect(approved.payload).toMatchObject({
      gameId,
      applicationId: appA,
      actor: { publicId: gm.publicId, nickname: 'Майстер' },
    });
  });

  it('cancelled_age / cancelled_game → applicant only, with no actor', async () => {
    const gm = await userWithAge(30);
    const gameId = await createGame(gm.cookie, {}, true);
    const minor = await userWithAge(17, 'Юний');
    const adult = await userWithAge(25, 'Дорослий');
    await apply(gameId, minor);
    await apply(gameId, adult);
    await ok(call('patch', `/api/games/${gameId}`, gm.cookie, { ageRating: '18+' }));
    expect(await notifiedOf('application.cancelled_age')).toEqual(ids(minor));
    expect((await one('application.cancelled_age')).payload).toMatchObject({ actor: null });
    await ok(call('post', `/api/games/${gameId}/cancel`, gm.cookie));
    expect(await notifiedOf('application.cancelled_game')).toEqual(ids(adult));
  });
});

describe('recipients: members', () => {
  it('left → GM; kicked/banned → the member only', async () => {
    const { gm, gameId, p1, p2, stranger } = await party();
    expect(
      (await db.select().from(notifications).where(eq(notifications.type, 'member.left'))).map(
        (n) => n.userId,
      ),
    ).toEqual([gm.id]);
    await ok(call('post', `/api/games/${gameId}/members/${p1.publicId}/kick`, gm.cookie), 204);
    await ok(call('post', `/api/games/${gameId}/members/${p2.publicId}/ban`, gm.cookie), 204);
    expect(await notifiedOf('member.kicked')).toEqual(ids(p1));
    expect(await notifiedOf('member.banned')).toEqual(ids(p2));
    const kicked = await one('member.kicked');
    expect(kicked).toMatchObject({ category: 'members', entityType: 'game', entityId: gameId });
    expect(kicked.payload).toEqual({
      gameId,
      gameTitle: 'Прокляття Страда',
      actor: { publicId: gm.publicId, nickname: 'Майстер' },
    });
    // Бан стороннього (не учасник, без заявки) нічого в нього не забрав — без сповіщення.
    await ok(call('post', `/api/games/${gameId}/members/${stranger.publicId}/ban`, gm.cookie), 204);
    expect(await notifiedOf('member.banned')).toEqual(ids(p2));
  });

  it('banning twice → one event, one notification; ban of an applicant → notified', async () => {
    const { gm, gameId, p1, stranger } = await party();
    for (let i = 0; i < 3; i++) {
      await ok(call('post', `/api/games/${gameId}/members/${p1.publicId}/ban`, gm.cookie), 204);
    }
    expect(await notifiedOf('member.banned')).toEqual(ids(p1));
    expect(await db.select().from(events).where(eq(events.type, 'member.banned'))).toHaveLength(1);
    await apply(gameId, stranger);
    await ok(call('post', `/api/games/${gameId}/members/${stranger.publicId}/ban`, gm.cookie), 204);
    expect(await notifiedOf('member.banned')).toEqual(ids(p1, stranger));
  });

  it('account deletion of a member → member.left to the GM with reason, anonymous actor', async () => {
    const { gm, gameId, p1 } = await party();
    await ok(call('delete', '/api/me', p1.cookie), 204);
    await dispatchEvents(deps);
    const rows = await db.select().from(notifications).where(eq(notifications.type, 'member.left'));
    const last = rows[rows.length - 1]!;
    expect(rows.map((r) => r.userId)).toEqual([gm.id, gm.id]);
    expect(last.payload).toEqual({
      gameId,
      gameTitle: 'Прокляття Страда',
      reason: 'account_deleted',
      actor: null,
    });
    // Звичайний вихід — без причини.
    expect(rows[0]!.payload).toMatchObject({ reason: null });
  });
});

describe('recipients: sessions', () => {
  it('rescheduled/cancelled → active members, not the GM-actor, former members or strangers', async () => {
    const { gm, gameId, p1, p2 } = await party();
    const [s1, s2] = await sessionsOf(gameId);
    const to = kyivAt(4, 18).startsAt;
    await ok(call('post', `/api/sessions/${s1!.id}/reschedule`, gm.cookie, { startsAt: to }));
    await ok(call('post', `/api/sessions/${s2!.id}/cancel`, gm.cookie, { reason: 'Захворів' }));
    expect(await notifiedOf('session.rescheduled')).toEqual(ids(p1, p2));
    expect(await notifiedOf('session.cancelled')).toEqual(ids(p1, p2));
    const r = await one('session.rescheduled');
    expect(r).toMatchObject({ category: 'sessions', entityType: 'session', entityId: s1!.id });
    expect(r.payload).toMatchObject({
      gameId,
      sessionId: s1!.id,
      from: s1!.startsAt.toISOString(),
      startsAt: to,
    });
    expect((await one('session.cancelled')).payload).toMatchObject({
      sessionId: s2!.id,
      startsAt: s2!.startsAt.toISOString(),
      reason: 'Захворів',
    });
  });

  it('deleted or pending accounts are never notified', async () => {
    const { gm, gameId, p1, p2 } = await party();
    await db.update(users).set({ status: 'deleted' }).where(eq(users.id, p2.id));
    const [s1] = await sessionsOf(gameId);
    await ok(call('post', `/api/sessions/${s1!.id}/cancel`, gm.cookie, { reason: 'Ні' }));
    expect(await notifiedOf('session.cancelled')).toEqual(ids(p1));
  });
});

describe('recipients: games', () => {
  it('started / rule_changed / finished → active members; auto-cancelled sessions are silent', async () => {
    const { gm, gameId, p1, p2 } = await party();
    await ok(call('post', `/api/games/${gameId}/start`, gm.cookie));
    expect(await notifiedOf('game.started')).toEqual(ids(p1, p2));
    const next = kyivAt(3);
    await ok(
      call('put', `/api/games/${gameId}/schedule`, gm.cookie, {
        startsAt: next.startsAt,
        recurrence: 'weekly',
        weekdays: [next.weekday],
      }),
    );
    expect(await notifiedOf('game.rule_changed')).toEqual(ids(p1, p2));
    await ok(call('post', `/api/games/${gameId}/finish`, gm.cookie));
    expect(await notifiedOf('game.finished')).toEqual(ids(p1, p2));
    // Події session.cancelled (rule_changed / game_finished) є, сповіщень — ні.
    expect(
      (await db.select().from(events).where(eq(events.type, 'session.cancelled'))).length,
    ).toBeGreaterThan(0);
    expect(await notifiedOf('session.cancelled')).toEqual([]);
    const [g] = await db
      .select({ slug: genres.slug })
      .from(games)
      .innerJoin(genres, eq(genres.id, games.genreId))
      .where(eq(games.id, gameId));
    expect((await one('game.finished')).payload).toEqual({
      gameId,
      gameTitle: 'Прокляття Страда',
      genreSlug: g!.slug,
      actor: { publicId: gm.publicId, nickname: 'Майстер' },
    });
    // Жанр — лише для game.finished.
    expect((await one('game.started')).payload).not.toHaveProperty('genreSlug');
  });

  it('converted_to_campaign → members', async () => {
    const gm = await userWithAge(30);
    const gameId = await createGame(
      gm.cookie,
      { kind: 'oneshot', recurrence: 'none', weekdays: [], startsAt: kyivAt(3).startsAt },
      true,
    );
    const p = await userWithAge(25);
    await join(gm, gameId, p);
    const next = kyivAt(5);
    await ok(
      call('post', `/api/games/${gameId}/convert-to-campaign`, gm.cookie, {
        startsAt: next.startsAt,
        recurrence: 'weekly',
        weekdays: [next.weekday],
      }),
    );
    expect(await notifiedOf('game.converted_to_campaign')).toEqual(ids(p));
    const [n] = await db
      .select()
      .from(notifications)
      .where(eq(notifications.type, 'game.converted_to_campaign'));
    expect(n!.payload).not.toHaveProperty('gameKind');
  });

  it('converted to a module → members get gameKind: module', async () => {
    const gm = await userWithAge(30);
    const gameId = await createGame(
      gm.cookie,
      { kind: 'oneshot', recurrence: 'none', weekdays: [], startsAt: kyivAt(3).startsAt },
      true,
    );
    const p = await userWithAge(25);
    await join(gm, gameId, p);
    const next = kyivAt(5);
    await ok(
      call('post', `/api/games/${gameId}/convert-to-campaign`, gm.cookie, {
        startsAt: next.startsAt,
        recurrence: 'weekly',
        weekdays: [next.weekday],
        kind: 'module',
      }),
    );
    expect(await notifiedOf('game.converted_to_campaign')).toEqual(ids(p));
    const [n] = await db
      .select()
      .from(notifications)
      .where(eq(notifications.type, 'game.converted_to_campaign'));
    expect(n!.payload).toMatchObject({ gameKind: 'module' });
  });

  it('cancelled by the GM → members; by account deletion → members with anonymous actor', async () => {
    const { gm, gameId, p1, p2 } = await party();
    await ok(call('post', `/api/games/${gameId}/cancel`, gm.cookie));
    expect(await notifiedOf('game.cancelled')).toEqual(ids(p1, p2));

    const gm2 = await userWithAge(30);
    const g2 = await createGame(gm2.cookie, {}, true);
    const m = await userWithAge(25);
    await join(gm2, g2, m);
    await ok(call('delete', '/api/me', gm2.cookie), 204);
    await dispatchEvents(deps);
    const rows = await db
      .select()
      .from(notifications)
      .where(sql`${notifications.type} = 'game.cancelled' AND ${notifications.entityId} = ${g2}`);
    expect(rows.map((r) => r.userId)).toEqual([m.id]);
    expect(rows[0]!.payload).toMatchObject({ reason: 'account_deleted', actor: null });
    // Кампейн — без дати гри (сесій багато).
    for (const r of await db
      .select()
      .from(notifications)
      .where(eq(notifications.type, 'game.cancelled'))) {
      expect(r.payload).not.toHaveProperty('startsAt');
    }
  });

  it('cancelled oneshot: one notification per member with the time of the game (and its window)', async () => {
    const make = async (patch: Record<string, unknown>) => {
      const gm = await userWithAge(30);
      const startsAt = kyivAt(3).startsAt;
      const gameId = await createGame(
        gm.cookie,
        { kind: 'oneshot', recurrence: 'none', weekdays: [], startsAt, ...patch },
        true,
      );
      const p = await userWithAge(25);
      await join(gm, gameId, p);
      return { gm, gameId, p, startsAt };
    };
    const payloadOf = async (userId: number) => {
      await dispatchEvents(deps);
      const all = await db.select().from(notifications).where(eq(notifications.userId, userId));
      expect(all.filter((n) => n.type === 'session.cancelled')).toEqual([]);
      const mine = all.filter((n) => n.type === 'game.cancelled');
      expect(mine).toHaveLength(1);
      return mine[0]!.payload;
    };
    const exact = await make({});
    await ok(call('post', `/api/games/${exact.gameId}/cancel`, exact.gm.cookie));
    const plain = await payloadOf(exact.p.id);
    expect(plain).toMatchObject({ startsAt: exact.startsAt });
    expect(plain).not.toHaveProperty('startWindowMinutes');

    // Вікно вже почалось, майстер видаляє акаунт: теж одне сповіщення з часом.
    const win = await make({ startWindowMinutes: 180 });
    const begun = new Date(Math.floor((Date.now() - 3_600_000) / 60_000) * 60_000);
    await db
      .update(gameSessions)
      .set({ startsAt: begun })
      .where(eq(gameSessions.gameId, win.gameId));
    await ok(call('delete', '/api/me', win.gm.cookie), 204);
    expect(await payloadOf(win.p.id)).toMatchObject({
      reason: 'account_deleted',
      startsAt: begun.toISOString(),
      startWindowMinutes: 180,
    });
  });
});

describe('recipients: ratings', () => {
  it('a real leave → members/GM notification plus rating invitations in the ratings category', async () => {
    const { gm, gameId, p1, p2, former, stranger } = await party();
    await ok(call('post', `/api/games/${gameId}/start`, gm.cookie));
    // Проведена сесія (минула), на якій були обидва активні учасники.
    await ratingFixtures(db).done(gameId, new Date(Date.now() - 2 * DAY), [p1.id, p2.id]);
    await dispatchEvents(deps);
    await ok(call('post', `/api/games/${gameId}/leave`, p1.cookie, LEAVE), 204);
    await dispatchEvents(deps);
    const [ev] = await db
      .select()
      .from(events)
      .where(eq(events.type, 'member.left'))
      .orderBy(sql`id desc`)
      .limit(1);
    const rows = await db.select().from(notifications).where(eq(notifications.eventId, ev!.id));
    expect(
      rows.map((r) => [r.userId, r.type, r.category]).sort((a, b) => `${a}`.localeCompare(`${b}`)),
    ).toEqual(
      [
        [gm.id, 'member.left', 'members'],
        [gm.id, 'rating.member_left', 'ratings'],
        [p2.id, 'rating.member_left', 'ratings'],
        [p1.id, 'rating.final_open', 'ratings'],
      ].sort((a, b) => `${a}`.localeCompare(`${b}`)),
    );
    expect(rows.some((r) => r.userId === former.id || r.userId === stranger.id)).toBe(false);
    // Повторна обробка — без дублів у жодній категорії.
    await db.update(events).set({ dispatchedAt: null });
    await dispatchEvents(deps);
    expect(
      await db.select().from(notifications).where(eq(notifications.eventId, ev!.id)),
    ).toHaveLength(4);
  });
});

describe('dispatcher', () => {
  afterEach(() => {
    delete dispatchHooks.beforePlan;
    vi.restoreAllMocks();
  });

  it('a transient DB error rejects and leaves events queued (no dispatch_error)', async () => {
    const gm = await userWithAge(30);
    const gameId = await createGame(gm.cookie, {}, true);
    await dispatchEvents(deps);
    await apply(gameId, await userWithAge(25));
    dispatchHooks.beforePlan = async () => {
      throw Object.assign(new Error('Deadlock found'), { errno: 1213 });
    };
    vi.spyOn(logger, 'error').mockImplementation(() => {});
    await expect(dispatchEvents(deps)).rejects.toThrow('Deadlock found');
    const [ev] = await db.select().from(events).where(eq(events.type, 'application.created'));
    expect(ev).toMatchObject({ dispatchedAt: null, dispatchError: null });
    delete dispatchHooks.beforePlan;
    await dispatchEvents(deps);
    expect(await notifiedOf('application.created')).toEqual([gm.id]);
  });

  it('dispatch_error of a DB failure keeps no bound values', async () => {
    const gm = await userWithAge(30);
    const gameId = await createGame(gm.cookie, {}, true);
    const a = await userWithAge(25);
    await dispatchEvents(deps);
    await apply(gameId, a);
    dispatchHooks.beforePlan = async () => {
      throw new DrizzleQueryError('insert into `t` values (?, ?)', [
        'LeakNick',
        'leak@example.com',
      ]);
    };
    vi.spyOn(logger, 'error').mockImplementation(() => {});
    await dispatchEvents(deps);
    delete dispatchHooks.beforePlan;
    const rows = await db.select().from(events).where(isNotNull(events.dispatchError));
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) {
      expect(r.dispatchError).toContain('Failed query');
      expect(r.dispatchError).not.toMatch(/LeakNick|leak@example\.com|params:/);
    }
  });

  it('a poison event is retried alone, then skipped with dispatch_error; the rest go through', async () => {
    const gm = await userWithAge(30);
    const gameId = await createGame(gm.cookie, {}, true);
    const [a, b, c] = await Promise.all([userWithAge(25), userWithAge(25), userWithAge(25)]);
    await dispatchEvents(deps);
    await apply(gameId, a);
    await apply(gameId, b);
    await apply(gameId, c);
    const evs = await db.select().from(events).where(isNull(events.dispatchedAt));
    const poison = evs.find((e) => e.userId === b.id)!;
    dispatchHooks.beforePlan = async (batch) => {
      if (batch.some((e) => e.id === poison.id)) throw new Error('boom');
    };
    const err = vi.spyOn(logger, 'error').mockImplementation(() => {});
    expect(await dispatchEvents(deps)).toBe(3);
    expect(err).toHaveBeenCalled();
    const [p] = await db.select().from(events).where(eq(events.id, poison.id));
    expect(p!.dispatchedAt).not.toBeNull();
    expect(p!.dispatchError).toBe('boom');
    const rows = await db.select().from(notifications);
    expect(rows.map((r) => r.eventId).sort()).toEqual(
      evs
        .filter((e) => e !== poison)
        .map((e) => e.id)
        .sort(),
    );
    expect(await db.select().from(events).where(isNull(events.dispatchedAt))).toEqual([]);
    const ok2 = await db.select().from(events).where(isNull(events.dispatchError));
    expect(ok2.length).toBe((await db.select().from(events)).length - 1);
    expect(emitted.filter((e) => e.userId === gm.id)).toHaveLength(2);
  });

  it('events without recipients are marked dispatched and create nothing', async () => {
    const u = await userWithAge(30);
    await ok(call('patch', '/api/me/timezone', u.cookie, { timezone: 'Europe/Warsaw' }));
    await createGame(u.cookie, {}, true); // game.created + game.published
    expect(await dispatchEvents(deps)).toBeGreaterThan(0);
    expect(await db.select().from(notifications)).toEqual([]);
    expect(await db.select().from(events).where(isNull(events.dispatchedAt))).toEqual([]);
    expect(await dispatchEvents(deps)).toBe(0);
    expect(emitted).toEqual([]);
  });

  it('reprocessing the same events creates no duplicates and no pings', async () => {
    const { gm, gameId } = await party();
    const [s1] = await sessionsOf(gameId);
    await ok(call('post', `/api/sessions/${s1!.id}/cancel`, gm.cookie, { reason: 'Ні' }));
    await dispatchEvents(deps);
    const before = await db.select().from(notifications);
    emitted.length = 0;
    await db.update(events).set({ dispatchedAt: null });
    await dispatchEvents(deps);
    expect(await db.select().from(notifications)).toEqual(before);
    expect(emitted).toEqual([]);
  });

  it('two concurrent dispatchers do not duplicate and process every event once', async () => {
    const gm = await userWithAge(30);
    const gameId = await createGame(gm.cookie, {}, true);
    const players = await Promise.all(Array.from({ length: 6 }, () => userWithAge(25)));
    for (const p of players) await apply(gameId, p);
    const results = await Promise.all([
      dispatchEvents(deps, { limit: 3 }),
      dispatchEvents(deps, { limit: 3 }),
      dispatchEvents(deps, { limit: 3 }),
    ]);
    while ((await dispatchEvents(deps, { limit: 3 })) > 0);
    expect(results.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(
      (await db.select().from(events)).length,
    );
    const rows = await db.select().from(notifications);
    expect(rows.filter((r) => r.type === 'application.created')).toHaveLength(6);
    expect(new Set(rows.map((r) => `${r.eventId}:${r.userId}`)).size).toBe(rows.length);
    expect(emitted.filter((e) => e.userId === gm.id)).toHaveLength(6);
  });

  it('skips an uncommitted event and picks it up after commit (no id cursor)', async () => {
    const gm = await userWithAge(30);
    const gameId = await createGame(gm.cookie, {}, true);
    const p = await userWithAge(25);
    await dispatchEvents(deps);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let inserted!: () => void;
    const insertedP = new Promise<void>((r) => (inserted = r));
    const slow = db.transaction(async (tx) => {
      await tx.insert(events).values({
        type: 'application.created',
        userId: p.id,
        entityType: 'application',
        entityId: 1,
        payload: { gameId },
      });
      inserted();
      await gate;
    });
    await insertedP;
    // Пізніша, але вже закомічена подія обробляється, рання незакомічена — пропускається.
    await logEvent(db, {
      type: 'application.created',
      userId: p.id,
      entityType: 'application',
      entityId: 2,
      payload: { gameId },
    });
    expect(await dispatchEvents(deps)).toBe(1);
    release();
    await slow;
    expect(await dispatchEvents(deps)).toBe(1);
    expect(await notifiedOf('application.created')).toEqual([gm.id, gm.id]);
  });

  it('pings notification.new {id} only after commit', async () => {
    const gm = await userWithAge(30);
    const gameId = await createGame(gm.cookie, {}, true);
    const p = await userWithAge(25);
    await dispatchEvents(deps);
    await apply(gameId, p);
    const seen: unknown[] = [];
    const prev = deps.realtime!;
    deps.realtime = {
      ...prev,
      toUser: (userId, event, payload) => {
        // Окреме з'єднання пулу бачить лише закомічене.
        seen.push(
          db
            .select()
            .from(notifications)
            .where(eq(notifications.id, (payload as { id: number }).id))
            .then((r) => ({ userId, event, payload, committed: r.length === 1 })),
        );
      },
    };
    try {
      await dispatchEvents(deps);
    } finally {
      deps.realtime = prev;
    }
    const [n] = await db.select().from(notifications);
    expect(await Promise.all(seen)).toEqual([
      { userId: gm.id, event: 'notification.new', payload: { id: n!.id }, committed: true },
    ]);
  });

  it('tolerates a missing realtime hub', async () => {
    const gm = await userWithAge(30);
    const gameId = await createGame(gm.cookie, {}, true);
    await apply(gameId, await userWithAge(25));
    const prev = deps.realtime;
    deps.realtime = undefined;
    try {
      await dispatchEvents(deps);
    } finally {
      deps.realtime = prev;
    }
    expect(await notifiedOf('application.created')).toEqual([gm.id]);
  });

  it('migration 0012 backfill marks pre-existing events dispatched (history is not notified)', async () => {
    const gm = await userWithAge(30);
    const gameId = await createGame(gm.cookie, {}, true);
    await apply(gameId, await userWithAge(25));
    const migration = readFileSync('src/db/migrations/0012_plan4_notifications.sql', 'utf8');
    const backfill = migration
      .split('--> statement-breakpoint')
      .map((s) => s.trim())
      .find((s) => s.includes('UPDATE `events`'))!;
    await db.execute(sql.raw(backfill));
    expect(await db.select().from(events).where(isNull(events.dispatchedAt))).toEqual([]);
    expect(await dispatchEvents(deps)).toBe(0);
    expect(await db.select().from(notifications)).toEqual([]);
  });

  it('runs as the recurring notifications.dispatch job', async () => {
    resetRegistry();
    try {
      registerJobs();
      await ensureRecurring(deps);
      const [job] = await db.select().from(jobs).where(eq(jobs.type, DISPATCH_JOB));
      expect(job).toBeDefined();
      const gm = await userWithAge(30);
      const gameId = await createGame(gm.cookie, {}, true);
      await apply(gameId, await userWithAge(25));
      await runDueJobs(deps, new Date(job!.runAt.getTime() + 1));
      expect((await db.select().from(notifications)).map((n) => n.userId)).toEqual([gm.id]);
    } finally {
      resetRegistry();
    }
  });
});
