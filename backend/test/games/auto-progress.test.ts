import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { AUTO_SETTLE_MS, autoFinishTime } from '@nri/shared';
import { createApp } from '../../src/app.js';
import {
  authIdentities,
  events,
  gameApplications,
  gameMembers,
  games,
  gameSessions,
  notificationPrefs,
  notifications,
  ratings,
  sessionAttendance,
  sessionRsvp,
  telegramOutbox,
  users,
} from '../../src/db/schema/index.js';
import {
  AUTO_PROGRESS_EVERY_MS,
  AUTO_PROGRESS_JOB,
  runAutoProgress,
} from '../../src/games/auto-progress.js';
import { loadFacts, sessionsOfUser } from '../../src/achievements/facts.js';
import { runDispatch } from '../../src/notifications/dispatcher.js';
import { registerJobs } from '../../src/jobs/index.js';
import { getHandler, getRecurring, resetRegistry } from '../../src/jobs/registry.js';
import { closeDeps, resetDb, testDeps } from '../helpers.js';
import { harness } from './fixtures.js';

const deps = await testDeps();
const { db, redis } = deps;
const app = createApp(deps);
const h = harness(deps, app);

beforeEach(async () => {
  await redis.flushdb();
  await resetDb(db);
});
afterAll(async () => {
  resetRegistry();
  await closeDeps(deps);
});

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Ціла хвилина в минулому (`ms` < 0) чи майбутньому. */
const at = (ms: number) => new Date(Math.floor((Date.now() + ms) / 60_000) * 60_000);

/** Опублікована гра з гравцем; перша сесія зсунута на `startsAt` (тривалість 4 год). */
async function setup(
  startsAt: Date,
  opts: { kind?: 'oneshot' | 'campaign'; players?: number; maxPlayers?: number } = {},
) {
  const { kind = 'oneshot', players = 1, maxPlayers = 5 } = opts;
  const gm = await h.userWithAge(30, 'gm_auto');
  const id = await h.createGame(
    gm.cookie,
    {
      kind,
      recurrence: 'none',
      weekdays: [],
      startsAt: at(2 * DAY).toISOString(),
      minPlayers: 1,
      maxPlayers,
      durationMinutes: 240,
    },
    true,
  );
  const people = [];
  for (let i = 0; i < players; i++) {
    const u = await h.userWithAge(25, `pl_auto_${i}`);
    await db
      .insert(gameMembers)
      .values({ gameId: id, userId: u.id, role: 'player', joinedAt: at(-30 * DAY) });
    people.push(u);
  }
  await db
    .update(games)
    .set({ startsAt, autoProgressSince: at(-40 * DAY), publishedAt: at(-30 * DAY) })
    .where(eq(games.id, id));
  await db
    .update(gameSessions)
    .set({ startsAt, ruleStartsAt: startsAt })
    .where(eq(gameSessions.gameId, id));
  const [s] = await db.select().from(gameSessions).where(eq(gameSessions.gameId, id));
  return { gm, id, sessionId: s!.id, people };
}
const gameOf = async (id: number) => (await db.select().from(games).where(eq(games.id, id)))[0]!;
const sessionOf = async (id: number) =>
  (await db.select().from(gameSessions).where(eq(gameSessions.id, id)))[0]!;
const typesOf = async (userId: number) =>
  (await db.select().from(notifications).where(eq(notifications.userId, userId)))
    .map((n) => n.type)
    .sort();
const run = () => runAutoProgress(deps, new Date());
const notHeld = (sessionId: number, cookie: string) =>
  h.call('post', `/api/sessions/${sessionId}/not-held`, cookie);

describe('автопочаток і автозавершення (План 80)', () => {
  it('зареєстровано кожні 5 хвилин', () => {
    resetRegistry();
    registerJobs();
    expect(getHandler(AUTO_PROGRESS_JOB)).toBeDefined();
    expect(getRecurring(AUTO_PROGRESS_JOB)).toEqual({ everyMs: AUTO_PROGRESS_EVERY_MS });
  });

  it('ваншот: почався — сповіщення майстру й гравцям; майстер — лише окреме', async () => {
    const { gm, id, people } = await setup(at(-10 * 60_000));
    expect(await run()).toEqual({ started: [id], finished: [], sessions: [] });
    expect((await gameOf(id)).status).toBe('started');
    await runDispatch(deps);
    expect(await typesOf(gm.id)).toEqual(['game.auto_started']);
    expect(await typesOf(people[0]!.id)).toEqual(['game.started']);
    const [ev] = await db.select().from(events).where(eq(events.type, 'game.started'));
    expect(ev).toMatchObject({ userId: null, payload: { auto: true } });
    // Повторний прогін нічого не дублює.
    expect(await run()).toEqual({ started: [], finished: [], sessions: [] });
    expect(await typesOf(gm.id)).toEqual(['game.auto_started']);
  });

  it('ще не час: до початку — нічого; до кінця + 30 хв — не завершується, після — так', async () => {
    const { id } = await setup(at(HOUR));
    expect((await run()).started).toEqual([]);
    const startAt = async (ms: number) =>
      db
        .update(gameSessions)
        .set({ startsAt: at(ms) })
        .where(eq(gameSessions.gameId, id));
    await startAt(-4.25 * HOUR);
    expect(await run()).toMatchObject({ started: [id], finished: [] });
    await startAt(-4.5 * HOUR - 60_000);
    expect(await run()).toMatchObject({ finished: [id] });
  });

  it('майстер продовжує сесію — автозавершення зсувається; час видно в списку сесій', async () => {
    const { gm, id, sessionId, people } = await setup(at(-4.75 * HOUR), { kind: 'campaign' });
    const list = async (cookie: string) =>
      (await h.call('get', `/api/games/${id}/sessions`, cookie)).body as {
        id: number;
        autoFinishAt?: string;
      }[];
    const due = (await list(people[0]!.cookie)).find((s) => s.id === sessionId)!;
    expect(due.autoFinishAt).toBe(autoFinishTime(at(-4.75 * HOUR), 240).toISOString());

    const ext = await h.call('post', `/api/sessions/${sessionId}/extend`, gm.cookie, {
      minutes: 60,
    });
    expect(ext.status).toBe(200);
    expect(ext.body).toMatchObject({ durationMinutes: 300 });
    expect(ext.body.autoFinishAt).toBe(autoFinishTime(at(-4.75 * HOUR), 300).toISOString());
    expect(await run()).toEqual({ started: [id], finished: [], sessions: [] });
    expect(await sessionOf(sessionId)).toMatchObject({ status: 'scheduled', durationMinutes: 300 });
  });

  it('продовжити: лише майстер, крок 30 хв, разом не довше 12 год', async () => {
    const { gm, sessionId, people } = await setup(at(-HOUR), { kind: 'campaign' });
    const ext = (cookie: string, minutes: number) =>
      h.call('post', `/api/sessions/${sessionId}/extend`, cookie, { minutes });
    expect((await ext(people[0]!.cookie, 30)).status).toBe(403);
    expect((await ext(gm.cookie, 45)).status).toBe(400);
    expect(await ext(gm.cookie, 510)).toMatchObject({
      status: 409,
      body: { error: { code: 'SESSION_TOO_LONG' } },
    });
    expect((await ext(gm.cookie, 480)).body).toMatchObject({ durationMinutes: 720 });
  });

  it('сесію, що ще не почалась, продовжити не можна', async () => {
    const future = await setup(at(HOUR), { kind: 'campaign' });
    const early = await h.call(
      'post',
      `/api/sessions/${future.sessionId}/extend`,
      future.gm.cookie,
      {
        minutes: 30,
      },
    );
    expect(early).toMatchObject({ status: 409, body: { error: { code: 'SESSION_NOT_STARTED' } } });
  });

  it('без автоматики поля часу автозавершення немає', async () => {
    const { gm, id, sessionId } = await setup(at(-HOUR), { kind: 'campaign' });
    await db.update(games).set({ autoProgressSince: null }).where(eq(games.id, id));
    const list = (await h.call('get', `/api/games/${id}/sessions`, gm.cookie)).body as {
      id: number;
      autoFinishAt?: string;
    }[];
    expect(list.find((s) => s.id === sessionId)).not.toHaveProperty('autoFinishAt');
  });

  it('ваншот завершується цілком: присутність без «Не зможу», оцінки відкрито', async () => {
    const { gm, id, sessionId, people } = await setup(at(-6 * HOUR), { players: 2 });
    await db.insert(sessionRsvp).values({ sessionId, userId: people[1]!.id, status: 'not_going' });
    expect(await run()).toEqual({ started: [id], finished: [id], sessions: [] });
    expect(await gameOf(id)).toMatchObject({ status: 'finished' });
    expect(await sessionOf(sessionId)).toMatchObject({ status: 'done', autoDone: true });
    const marks = await db
      .select()
      .from(sessionAttendance)
      .where(eq(sessionAttendance.sessionId, sessionId));
    expect(new Map(marks.map((m) => [m.userId, m.present]))).toEqual(
      new Map([
        [people[0]!.id, true],
        [people[1]!.id, false],
      ]),
    );
    await runDispatch(deps);
    expect(await typesOf(people[0]!.id)).toContain('rating.final_open');
    expect(await typesOf(gm.id)).toEqual(
      ['game.auto_finished', 'game.auto_started', 'rating.final_open'].sort(),
    );
  });

  it('кампанія: сесія проведена, гра триває, набір лишається відкритим', async () => {
    const { gm, id, sessionId } = await setup(at(-6 * HOUR), { kind: 'campaign' });
    expect(await run()).toEqual({ started: [id], finished: [], sessions: [sessionId] });
    expect(await gameOf(id)).toMatchObject({ status: 'started', showWhenFull: true });
    expect(await sessionOf(sessionId)).toMatchObject({ status: 'done', autoDone: true });
    expect(await typesOf(gm.id)).toEqual(['game.auto_started', 'session.auto_done']);
  });

  it('гравець, прийнятий після сесії, на ній не був: сам він нічого не запускає', async () => {
    const { id, sessionId, people } = await setup(at(-6 * HOUR), { kind: 'campaign', players: 2 });
    const joined = (userId: number, joinedAt: Date) =>
      db
        .update(gameMembers)
        .set({ joinedAt })
        .where(and(eq(gameMembers.gameId, id), eq(gameMembers.userId, userId)));
    await joined(people[0]!.id, at(-HOUR));
    await joined(people[1]!.id, at(-HOUR));
    expect(await run()).toEqual({ started: [], finished: [], sessions: [] });
    await joined(people[1]!.id, at(-10 * DAY));
    expect((await run()).sessions).toEqual([sessionId]);
    const marks = await db.select().from(sessionAttendance);
    expect(marks.map((m) => m.userId)).toEqual([people[1]!.id]);
  });

  it('повна кампанія з пошуку ховається, як і після ручного старту', async () => {
    const { id } = await setup(at(-10 * 60_000), { kind: 'campaign', maxPlayers: 1 });
    await run();
    expect(await gameOf(id)).toMatchObject({ status: 'started', showWhenFull: false });
  });

  it('не чіпає: вимкнено, без гравців, усі «Не зможу», приблизний час, давня, до ввімкнення', async () => {
    const idle = { started: [], finished: [], sessions: [] };
    const { id, sessionId, people } = await setup(at(-6 * HOUR));
    const set = (patch: Partial<typeof games.$inferInsert>) =>
      db.update(games).set(patch).where(eq(games.id, id));
    const ses = (patch: Partial<typeof gameSessions.$inferInsert>) =>
      db.update(gameSessions).set(patch).where(eq(gameSessions.id, sessionId));
    await set({ autoProgressSince: null });
    expect(await run()).toEqual(idle);
    await set({ autoProgressSince: at(-HOUR) });
    expect(await run()).toEqual(idle);
    await set({ autoProgressSince: at(-40 * DAY), deadAt: new Date() });
    expect(await run()).toEqual(idle);
    await set({ deadAt: null });
    await ses({ startWindowMinutes: 60 });
    expect(await run()).toEqual(idle);
    await ses({ startWindowMinutes: null, startsAt: at(-8 * DAY) });
    expect(await run()).toEqual(idle);
    await ses({ startsAt: at(-6 * HOUR) });
    await db.insert(sessionRsvp).values({ sessionId, userId: people[0]!.id, status: 'not_going' });
    expect(await run()).toEqual(idle);
    await db.delete(gameMembers).where(eq(gameMembers.gameId, id));
    expect(await run()).toEqual(idle);
    expect((await gameOf(id)).status).toBe('recruiting');
  });

  it('покинута кампанія: після трьох сесій самої автоматики без «Буду» далі не відмічає', async () => {
    const { gm, id, sessionId, people } = await setup(at(-6 * HOUR), { kind: 'campaign' });
    for (const d of [8, 15, 22]) {
      await db.insert(gameSessions).values({
        gameId: id,
        origin: 'manual',
        startsAt: at(-d * DAY),
        durationMinutes: 240,
        status: 'done',
        doneAt: at(-d * DAY + 5 * HOUR),
        autoDone: true,
      });
    }
    expect(await run()).toEqual({ started: [id], finished: [], sessions: [] });
    // Автоматика вимкнулась сама, майстер знає; стан сесії не змінено.
    expect((await gameOf(id)).autoProgressSince).toBeNull();
    expect(await typesOf(gm.id)).toEqual(['game.auto_off', 'game.auto_started']);
    expect((await sessionOf(sessionId)).status).toBe('scheduled');
    // Хтось відповів «Буду» — грають: після ввімкнення працює далі.
    await db
      .update(games)
      .set({ autoProgressSince: at(-40 * DAY) })
      .where(eq(games.id, id));
    await db.insert(sessionRsvp).values({ sessionId, userId: people[0]!.id, status: 'going' });
    expect((await run()).sessions).toEqual([sessionId]);
  });

  it('сповіщення не вимкнути: категорію «Ігри» в Telegram вимкнено, тихі години — без звуку', async () => {
    const { gm, sessionId } = await setup(at(-6 * HOUR));
    await db
      .insert(authIdentities)
      .values({ userId: gm.id, provider: 'telegram', subject: '777001' });
    await db.insert(notificationPrefs).values({
      userId: gm.id,
      telegram: { games: false } as never,
      reminderOffsets: [],
      quietHoursEnabled: true,
      quietHoursStart: '00:00',
      quietHoursEnd: '23:59',
    });
    await run();
    const rows = await db.select().from(telegramOutbox).where(eq(telegramOutbox.userId, gm.id));
    expect(rows.map((r) => r.kind).sort()).toEqual(['game.auto_finished', 'game.auto_started']);
    expect(rows.every((r) => r.silent && r.nextTryAt <= new Date())).toBe(true);
    expect(rows.find((r) => r.kind === 'game.auto_finished')!.buttons).toEqual([
      { action: 'not_held', sessionId },
    ]);
  });
});

describe('«Не відбулася»', () => {
  it('ваншот: сесію скасовано, гра знову набирає, перенесення оживляє її', async () => {
    const { gm, id, sessionId, people } = await setup(at(-6 * HOUR));
    await run();
    const list = await h.call('get', `/api/games/${id}/sessions`, gm.cookie);
    expect(list.body[0].autoDone).toBe(true);
    const seen = await h.call('get', `/api/games/${id}/sessions`, people[0]!.cookie);
    expect(seen.body[0].autoDone).toBeUndefined();

    expect((await notHeld(sessionId, people[0]!.cookie)).status).toBe(403);
    const res = await notHeld(sessionId, gm.cookie);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'cancelled', cancelReason: 'not_held' });
    expect(await gameOf(id)).toMatchObject({
      status: 'recruiting',
      startedAt: null,
      finishedAt: null,
    });
    expect((await notHeld(sessionId, gm.cookie)).status).toBe(409);
    await runDispatch(deps);
    expect(await typesOf(people[0]!.id)).toContain('session.cancelled');
    // Скасована сесія автоматику не цікавить, а після перенесення все працює знову.
    expect(await run()).toEqual({ started: [], finished: [], sessions: [] });
    const moved = await h.call('post', `/api/sessions/${sessionId}/reschedule`, gm.cookie, {
      startsAt: at(3 * DAY).toISOString(),
    });
    expect(moved.status).toBe(200);
    expect(moved.body.status).toBe('scheduled');
  });

  it('заявка, яку закрило автозавершення, знову чекає рішення', async () => {
    const { gm, id, sessionId } = await setup(at(-6 * HOUR));
    const late = await h.userWithAge(25, 'pl_late');
    await db.insert(gameApplications).values({
      gameId: id,
      userId: late.id,
      answers: [],
      constraints: [],
      warningsAcceptedAt: new Date(),
    });
    await run();
    const status = async () =>
      (await db.select().from(gameApplications).where(eq(gameApplications.gameId, id)))[0]!.status;
    expect(await status()).toBe('cancelled');
    await notHeld(sessionId, gm.cookie);
    expect(await status()).toBe('pending');
  });

  it('майстер підтверджує сесію автоматики: виправляє присутність', async () => {
    const { gm, sessionId, people } = await setup(at(-6 * HOUR), { players: 2 });
    await run();
    const ids = await db.select({ id: users.id, publicId: users.publicId }).from(users);
    const pub = (id: number) => ids.find((u) => u.id === id)!.publicId;
    const body = {
      attendance: [
        { publicId: pub(people[0]!.id), present: true },
        { publicId: pub(people[1]!.id), present: false },
      ],
      summary: null,
    };
    const finish = () => h.call('post', `/api/sessions/${sessionId}/finish`, gm.cookie, body);
    const res = await finish();
    expect(res.status).toBe(200);
    expect(res.body.autoDone).toBeUndefined();
    expect(await sessionOf(sessionId)).toMatchObject({ status: 'done', autoDone: false });
    const marks = await db.select().from(sessionAttendance);
    // Автоматика відмітила його присутнім — право оцінити сесію лишається.
    expect(marks.find((m) => m.userId === people[1]!.id)).toMatchObject({
      present: false,
      ratingKept: true,
    });
    expect(marks.find((m) => m.userId === people[0]!.id)).toMatchObject({ ratingKept: false });
    expect((await finish()).status).toBe(409);
  });

  it('ваншот, який почала автоматика, перенесли: набір знову відкрито; почав майстер — ні', async () => {
    const { gm, id, sessionId } = await setup(at(-10 * 60_000));
    await run();
    const move = (days: number) =>
      h.call('post', `/api/sessions/${sessionId}/reschedule`, gm.cookie, {
        startsAt: at(days * DAY).toISOString(),
      });
    expect((await move(3)).status).toBe(200);
    expect(await gameOf(id)).toMatchObject({ status: 'recruiting', startedAt: null });
    expect((await h.call('post', `/api/games/${id}/start`, gm.cookie)).status).toBe(200);
    expect((await move(4)).status).toBe(200);
    expect((await gameOf(id)).status).toBe('started');
  });

  it('без строку й для ручних; оцінив гравець — гра була, оцінку майстер так не зітре', async () => {
    const { gm, id, sessionId, people } = await setup(at(-6 * HOUR), { kind: 'campaign' });
    await run();
    const old = new Date(Date.now() - 400 * DAY);
    await db
      .update(gameSessions)
      .set({ doneAt: old, autoDone: false })
      .where(eq(gameSessions.id, sessionId));
    const rate = (raterId: number, rateeId: number, role: 'gm' | 'player_from_gm') =>
      db.insert(ratings).values({
        raterId,
        rateeId,
        gameId: id,
        sessionId,
        kind: 'session',
        role,
        overall: 1,
      });
    await rate(people[0]!.id, gm.id, 'gm');
    await rate(gm.id, people[0]!.id, 'player_from_gm');
    const refused = await notHeld(sessionId, gm.cookie);
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('SESSION_RATED');
    expect(await db.select().from(ratings)).toHaveLength(2);
    // Лишилась тільки оцінка самого майстра — вона зникає разом із сесією.
    await db.delete(ratings).where(eq(ratings.raterId, people[0]!.id));
    expect((await notHeld(sessionId, gm.cookie)).status).toBe(200);
    expect(await db.select().from(ratings)).toHaveLength(0);
    expect((await gameOf(id)).status).toBe('started');
  });

  it('з Telegram — та сама дія', async () => {
    const { gm, sessionId } = await setup(at(-6 * HOUR));
    await run();
    await db
      .insert(authIdentities)
      .values({ userId: gm.id, provider: 'telegram', subject: '777002' });
    const res = await h
      .call('post', '/api/internal/telegram/action', undefined, {
        telegramId: '777002',
        action: 'not_held',
        id: sessionId,
      })
      .set('X-Internal-Key', deps.env.INTERNAL_API_KEY);
    expect(res.body).toMatchObject({ ok: true, result: 'not_held' });
    expect((await sessionOf(sessionId)).status).toBe('cancelled');
  });

  it('ачівки за автоматичну сесію чекають 7 днів, літопис — ні', async () => {
    const { sessionId, people } = await setup(at(-6 * HOUR));
    await run();
    const me = people[0]!.id;
    const counted = async () =>
      (await loadFacts(db, [me], new Date())).facts.get(me)!.sessions.length;
    expect((await sessionsOfUser(db, me, new Date())).length).toBe(1);
    expect(await counted()).toBe(0);
    await db
      .update(gameSessions)
      .set({ doneAt: new Date(Date.now() - AUTO_SETTLE_MS - 1000), startsAt: at(-8 * DAY) })
      .where(eq(gameSessions.id, sessionId));
    expect(await counted()).toBe(1);
  });
});

describe('вимикач', () => {
  const since = async (id: number) => (await gameOf(id)).autoProgressSince;

  it('нова гра — за налаштуванням майстра, явне значення сильніше; копія — як оригінал', async () => {
    const gm = await h.userWithAge(30, 'gm_switch');
    const base = { kind: 'oneshot', recurrence: 'none', weekdays: [] };
    expect(await since(await h.createGame(gm.cookie, base))).not.toBeNull();
    const off = await h.call('patch', '/api/me/settings', gm.cookie, { gameAutoProgress: false });
    expect(off.body).toEqual({ calendarAutoBusy: true, gameAutoProgress: false });
    const id = await h.createGame(gm.cookie, base);
    expect(await since(id)).toBeNull();
    const on = await h.createGame(gm.cookie, { ...base, autoProgress: true });
    expect(await since(on)).not.toBeNull();
    const copy = await h.call('post', `/api/games/${on}/clone`, gm.cookie);
    expect(copy.body.autoProgress).toBe(true);
    expect((await h.call('patch', '/api/me/settings', gm.cookie, {})).status).toBe(400);
  });

  it('PATCH гри: вимкнути, увімкнути з цієї миті; для учасників гра не «оновлена»', async () => {
    const { gm, id, people } = await setup(at(2 * DAY));
    const before = (await gameOf(id)).updatedAt;
    const patch = (autoProgress: boolean) =>
      h.call('patch', `/api/games/${id}`, gm.cookie, { autoProgress });
    expect((await patch(false)).body.autoProgress).toBe(false);
    expect(await since(id)).toBeNull();
    await patch(true);
    expect((await since(id))!.getTime()).toBeGreaterThan(Date.now() - 60_000);
    expect((await gameOf(id)).updatedAt).toEqual(before);
    // Інша правка налаштування не зачіпає; гравець його не бачить.
    const kept = await since(id);
    await h.call('patch', `/api/games/${id}`, gm.cookie, { description: 'Інший опис' });
    expect(await since(id)).toEqual(kept);
    const seen = await h.call('get', `/api/games/${id}`, people[0]!.cookie);
    expect(seen.body.autoProgress).toBeUndefined();
    expect(
      await db
        .select()
        .from(gameMembers)
        .where(and(eq(gameMembers.gameId, id), eq(gameMembers.userId, people[0]!.id))),
    ).toHaveLength(1);
  });
});
