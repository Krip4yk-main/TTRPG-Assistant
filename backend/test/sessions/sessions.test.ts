import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { and, asc, eq } from 'drizzle-orm';
import { toZoned, zonedToUtc, type SessionDto } from '@nri/shared';
import { createApp } from '../../src/app.js';
import { patchHooks, ruleHooks } from '../../src/games/games.service.js';
import { sendReminders } from '../../src/notifications/reminders.js';
import { deleteAccount } from '../../src/users/users.service.js';
import { gameBusyIntervals } from '../../src/calendar/game-busy.service.js';
import {
  events,
  games,
  gameSessions,
  sessionAttendance,
  sessionRsvp,
} from '../../src/db/schema/index.js';
import { closeDeps, resetDb, testDeps } from '../helpers.js';
import { harness } from '../games/fixtures.js';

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

const DAY = 86_400_000;
const TZ = 'Europe/Kyiv';

/** 19:00 Kyiv через `daysAhead` діб + його день тижня (0 — понеділок). */
function kyivAt(daysAhead: number, hour = 19) {
  const z = toZoned(new Date(Date.now() + daysAhead * DAY), TZ);
  const start = zonedToUtc({ year: z.year, month: z.month, day: z.day, hour, minute: 0 }, TZ);
  return { startsAt: start.toISOString(), weekday: z.weekday };
}

type User = Awaited<ReturnType<typeof userWithAge>>;

async function join(gm: User, gameId: number, p: User): Promise<void> {
  const a = await call('post', `/api/games/${gameId}/applications`, p.cookie, {
    warningsAccepted: true,
    answers: [],
  });
  if (a.status !== 201) throw new Error(`apply ${a.status} ${JSON.stringify(a.body)}`);
  const ok = await call('post', `/api/applications/${a.body.id}/approve`, gm.cookie);
  if (ok.status !== 200) throw new Error(`approve ${ok.status} ${JSON.stringify(ok.body)}`);
}

/** Щотижнева кампанія з першою сесією через 2 доби, опублікована. */
async function weekly(patch: Record<string, unknown> = {}) {
  const gm = await userWithAge(30);
  const first = kyivAt(2);
  const gameId = await createGame(
    gm.cookie,
    { startsAt: first.startsAt, weekdays: [first.weekday], ...patch },
    true,
  );
  return { gm, gameId, first };
}

async function oneshot(patch: Record<string, unknown> = {}) {
  const gm = await userWithAge(30);
  const gameId = await createGame(
    gm.cookie,
    { kind: 'oneshot', recurrence: 'none', weekdays: [], startsAt: kyivAt(3).startsAt, ...patch },
    true,
  );
  return { gm, gameId };
}

const rows = (gameId: number) =>
  db
    .select()
    .from(gameSessions)
    .where(eq(gameSessions.gameId, gameId))
    .orderBy(asc(gameSessions.startsAt), asc(gameSessions.id));

const eventsOf = (type: string) => db.select().from(events).where(eq(events.type, type));

/** Переносить сесію в минуле напряму в БД (щоб її можна було завершити). */
async function moveToPast(sessionId: number) {
  await db
    .update(gameSessions)
    .set({ startsAt: new Date(Math.floor((Date.now() - 3 * 3_600_000) / 60_000) * 60_000) })
    .where(eq(gameSessions.id, sessionId));
}

describe('materialization on publish', () => {
  it('publishing a weekly game creates 4 sessions; GET does not duplicate', async () => {
    const { gm, gameId, first } = await weekly();
    const r = await rows(gameId);
    expect(r).toHaveLength(4);
    expect(r[0]!.startsAt.toISOString()).toBe(first.startsAt);
    const res = await call('get', `/api/games/${gameId}/sessions`, gm.cookie);
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(4);
    expect(res.body[0]).toEqual({
      id: r[0]!.id,
      gameId,
      startsAt: first.startsAt,
      durationMinutes: 240,
      startWindowMinutes: null,
      status: 'scheduled',
      origin: 'rule',
      rescheduled: false,
      cancelReason: null,
      summary: null,
      summarySentAt: null,
      doneAt: null,
      myRsvp: null,
      rsvpSummary: { going: 0, notGoing: 0, members: [] },
      // Сесії з публікації створив сам майстер — для нього не «нові».
      seen: 'seen',
      xCard: false,
      // Автоматика (План 80) типово ввімкнена: час автозавершення — кінець + 30 хв.
      autoFinishAt: new Date(Date.parse(first.startsAt) + 270 * 60_000).toISOString(),
    } satisfies SessionDto);
    await call('get', `/api/games/${gameId}/sessions`, gm.cookie);
    expect(await rows(gameId)).toHaveLength(4);
  });

  it('draft has no sessions; oneshot gets its single session at publish', async () => {
    const gm = await userWithAge(30);
    const draft = await createGame(gm.cookie, {
      startsAt: kyivAt(2).startsAt,
      weekdays: [],
      recurrence: 'none',
    });
    expect(await rows(draft)).toHaveLength(0);
    const { gameId } = await oneshot();
    expect(await rows(gameId)).toHaveLength(1);
  });
});

describe('GET /api/games/:id/sessions', () => {
  it('GM and active members — 200; strangers and former members — 403; guest — 401', async () => {
    const { gm, gameId } = await weekly();
    const p = await userWithAge(25);
    const stranger = await userWithAge(25);
    await join(gm, gameId, p);
    expect((await call('get', `/api/games/${gameId}/sessions`, p.cookie)).status).toBe(200);
    const s = await call('get', `/api/games/${gameId}/sessions`, stranger.cookie);
    expect(s.status).toBe(403);
    expect(s.body.error.code).toBe('NOT_A_MEMBER');
    expect((await call('get', `/api/games/${gameId}/sessions`)).status).toBe(401);
    await call('post', `/api/games/${gameId}/leave`, p.cookie, {
      noteForGm: 'Не встигаю за розкладом',
    });
    expect((await call('get', `/api/games/${gameId}/sessions`, p.cookie)).status).toBe(403);
  });

  it("someone else's draft → 404", async () => {
    const gm = await userWithAge(30);
    const other = await userWithAge(30);
    const draft = await createGame(gm.cookie);
    expect((await call('get', `/api/games/${draft}/sessions`, other.cookie)).status).toBe(404);
  });
});

describe('old sessions (PROD-4)', () => {
  /** Сесія `daysAgo` діб тому (ціла секунда) напряму в БД. */
  async function old(
    gameId: number,
    daysAgo: number,
    patch: Partial<typeof gameSessions.$inferInsert> = {},
  ): Promise<number> {
    const [r] = await db
      .insert(gameSessions)
      .values({
        gameId,
        startsAt: new Date(Math.floor(Date.now() / 1000) * 1000 - daysAgo * DAY),
        durationMinutes: 240,
        status: 'done',
        origin: 'manual',
        ...patch,
      })
      .$returningId();
    return r!.id;
  }
  const list = async (gameId: number, cookie: string) => {
    const r = await call('get', `/api/games/${gameId}/sessions`, cookie);
    expect(r.status).toBe(200);
    return {
      ids: (r.body as SessionDto[]).map((s) => s.id),
      items: r.body as SessionDto[],
      more: r.headers['x-sessions-earlier'],
    };
  };
  const earlier = (gameId: number, cookie?: string, q = '') =>
    call('get', `/api/games/${gameId}/sessions/earlier${q}`, cookie);

  it('unfinished past sessions are listed without the 30-day limit; done and cancelled are earlier', async () => {
    const { gm, gameId } = await weekly();
    expect((await list(gameId, gm.cookie)).more).toBe('0');
    const forgotten = await old(gameId, 200, { status: 'scheduled' });
    const done = await old(gameId, 40, { summary: 'Знайшли карту' });
    const cancelled = await old(gameId, 60, { status: 'cancelled', cancelReason: 'Хвороба' });
    const recent = await old(gameId, 29);
    const l = await list(gameId, gm.cookie);
    expect(l.ids.slice(0, 2)).toEqual([forgotten, recent]);
    expect(l.ids).not.toContain(done);
    expect(l.ids).not.toContain(cancelled);
    expect(l.more).toBe('1');
    const e = await earlier(gameId, gm.cookie);
    expect(e.status).toBe(200);
    expect(e.body.items.map((s: SessionDto) => s.id)).toEqual([done, cancelled]);
    expect(e.body.items[0].summary).toBe('Знайшли карту');
    expect(e.body.nextCursor).toBeNull();
    // Забуту сесію можна завершити — і вона переходить до раніших.
    const fin = await call('post', `/api/sessions/${forgotten}/finish`, gm.cookie, {
      attendance: [],
      summary: 'Нарешті',
    });
    expect(fin.status).toBe(200);
    expect((await list(gameId, gm.cookie)).ids).not.toContain(forgotten);
    expect((await earlier(gameId, gm.cookie)).body.items.at(-1)).toMatchObject({
      id: forgotten,
      status: 'done',
      summary: 'Нарешті',
    });
  });

  it('20 per page by default; equal start times neither repeat nor get lost between pages', async () => {
    const { gm, gameId } = await weekly();
    const at = new Date(Math.floor(Date.now() / 1000) * 1000 - 50 * DAY);
    const ids: number[] = [];
    for (let i = 0; i < 45; i++) ids.push(await old(gameId, 0, { startsAt: at }));
    const got: number[] = [];
    const sizes: number[] = [];
    let q = '';
    for (let guard = 0; guard < 5; guard++) {
      const r = await earlier(gameId, gm.cookie, q);
      sizes.push(r.body.items.length);
      got.push(...r.body.items.map((s: SessionDto) => s.id));
      if (!r.body.nextCursor) break;
      q = `?cursor=${encodeURIComponent(r.body.nextCursor)}`;
    }
    expect(sizes).toEqual([20, 20, 5]);
    expect(got).toEqual([...ids].reverse());
    // Рівно повна остання сторінка — без зайвої порожньої.
    const exact = await earlier(gameId, gm.cookie, '?limit=45');
    expect(exact.body.items).toHaveLength(45);
    expect(exact.body.nextCursor).toBeNull();
  });

  it('the list keeps the 50 newest unfinished; the rest is reachable page by page', async () => {
    const { gm, gameId } = await weekly();
    const at = new Date(Math.floor(Date.now() / 1000) * 1000 - 90 * DAY);
    const ids: number[] = [];
    // Однаковий час — межа «50 найновіших» проходить по id.
    for (let i = 0; i < 53; i++) {
      ids.push(await old(gameId, 0, { status: 'scheduled', startsAt: at }));
    }
    const done = await old(gameId, 45);
    const l = await list(gameId, gm.cookie);
    expect(l.ids.slice(0, 50)).toEqual(ids.slice(3));
    expect(l.ids).not.toContain(ids[2]);
    expect(l.more).toBe('1');
    const e = await earlier(gameId, gm.cookie);
    expect(e.body.items.map((s: SessionDto) => s.id)).toEqual([done, ids[2], ids[1], ids[0]]);
  });

  it('51 unfinished and nothing closed: exactly one is earlier; 50 — none', async () => {
    const { gm, gameId } = await weekly();
    const at = new Date(Math.floor(Date.now() / 1000) * 1000 - 90 * DAY);
    const ids: number[] = [];
    for (let i = 0; i < 50; i++) {
      ids.push(await old(gameId, 0, { status: 'scheduled', startsAt: at }));
    }
    expect((await list(gameId, gm.cookie)).more).toBe('0');
    expect((await earlier(gameId, gm.cookie)).body).toEqual({ items: [], nextCursor: null });
    const oldest = await old(gameId, 91, { status: 'scheduled' });
    const l = await list(gameId, gm.cookie);
    expect(l.ids.slice(0, 50)).toEqual(ids);
    expect(l.more).toBe('1');
    const e = await earlier(gameId, gm.cookie);
    expect(e.body.items.map((s: SessionDto) => s.id)).toEqual([oldest]);
    expect(e.body.nextCursor).toBeNull();
  });

  it('limit=1 across the cap boundary: every session exactly once, in the list or a page', async () => {
    const { gm, gameId } = await weekly();
    const at = new Date(Math.floor(Date.now() / 1000) * 1000 - 90 * DAY);
    const ids: number[] = [];
    // Той самий час: кожна 10-та закрита, тож закриті є по обидва боки межі «50 найновіших».
    for (let i = 0; i < 60; i++) {
      const status = i % 10 === 0 ? 'done' : 'scheduled';
      ids.push(await old(gameId, 0, { status, startsAt: at }));
    }
    const listed = (await list(gameId, gm.cookie)).ids.filter((id) => ids.includes(id));
    expect(listed).toHaveLength(50);
    const got: number[] = [];
    let q = '?limit=1';
    for (let guard = 0; guard < 20; guard++) {
      const r = await earlier(gameId, gm.cookie, q);
      got.push(...r.body.items.map((s: SessionDto) => s.id));
      if (!r.body.nextCursor) break;
      q = `?limit=1&cursor=${r.body.nextCursor}`;
    }
    expect(got).toEqual([...got].sort((a, b) => b - a));
    expect([...listed, ...got].sort((a, b) => a - b)).toEqual(ids);
  });

  it('earlier sessions: the same access as the list, per-viewer RSVP and summaries', async () => {
    const { gm, gameId } = await weekly();
    const p = await userWithAge(25);
    const other = await userWithAge(25);
    const stranger = await userWithAge(25);
    await join(gm, gameId, p);
    await join(gm, gameId, other);
    const id = await old(gameId, 40, { summary: 'Таємниця' });
    await db.insert(sessionRsvp).values([
      { sessionId: id, userId: p.id, status: 'going' },
      { sessionId: id, userId: other.id, status: 'not_going' },
    ]);
    const mine = (await earlier(gameId, p.cookie)).body.items[0];
    expect(mine).toMatchObject({ summary: 'Таємниця', myRsvp: 'going', rsvpSummary: null });
    expect((await earlier(gameId, gm.cookie)).body.items[0]).toMatchObject({
      myRsvp: null,
      rsvpSummary: { going: 1, notGoing: 1 },
    });
    expect((await earlier(gameId)).status).toBe(401);
    const s = await earlier(gameId, stranger.cookie);
    expect([s.status, s.body.error.code]).toEqual([403, 'NOT_A_MEMBER']);
    await call('post', `/api/games/${gameId}/leave`, p.cookie, {
      noteForGm: 'Не встигаю за розкладом',
    });
    const left = await earlier(gameId, p.cookie);
    expect([left.status, left.body.error.code]).toEqual([403, 'NOT_A_MEMBER']);
    // Відповідь того, хто вийшов, майстру більше не показується.
    expect((await earlier(gameId, gm.cookie)).body.items[0].rsvpSummary).toMatchObject({
      going: 0,
      notGoing: 1,
    });
    const draftGm = await userWithAge(30);
    const draft = await createGame(draftGm.cookie);
    expect((await earlier(draft, p.cookie)).status).toBe(404);
    expect((await earlier(999_999, p.cookie)).status).toBe(404);
  });

  it('bad cursor and limit → 400', async () => {
    const { gm, gameId } = await weekly();
    for (const q of [
      'cursor=abc',
      'cursor=1_2_3',
      'cursor=-1_2',
      'cursor=999999999999999_1',
      'cursor=1_1&cursor=2_2',
      'limit=0',
      'limit=101',
      'limit=x',
    ]) {
      expect((await earlier(gameId, gm.cookie, `?${q}`)).status, q).toBe(400);
    }
    expect((await earlier(gameId, gm.cookie, '?cursor=')).status).toBe(200);
  });
});

describe('POST /api/sessions/:id/reschedule', () => {
  it('GM moves a session; it stays moved after re-materialization; event', async () => {
    const { gm, gameId } = await weekly();
    const [s] = await rows(gameId);
    const to = kyivAt(4, 18).startsAt;
    const res = await call('post', `/api/sessions/${s!.id}/reschedule`, gm.cookie, {
      startsAt: to,
      durationMinutes: 180,
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ startsAt: to, durationMinutes: 180, rescheduled: true });
    await call('get', `/api/games/${gameId}/sessions`, gm.cookie);
    const after = await rows(gameId);
    expect(after).toHaveLength(4);
    expect(after.filter((r) => r.startsAt.toISOString() === s!.startsAt.toISOString())).toEqual([]);
    const ev = await eventsOf('session.rescheduled');
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ userId: gm.id, entityType: 'session', entityId: s!.id });
    expect(ev[0]!.payload).toMatchObject({ gameId, from: s!.startsAt.toISOString(), to });
  });

  it('a member cannot reschedule (403); a stranger — 403', async () => {
    const { gm, gameId } = await weekly();
    const p = await userWithAge(25);
    const stranger = await userWithAge(25);
    await join(gm, gameId, p);
    const [s] = await rows(gameId);
    const body = { startsAt: kyivAt(5).startsAt };
    expect((await call('post', `/api/sessions/${s!.id}/reschedule`, p.cookie, body)).status).toBe(
      403,
    );
    expect(
      (await call('post', `/api/sessions/${s!.id}/reschedule`, stranger.cookie, body)).status,
    ).toBe(403);
    expect((await call('post', `/api/sessions/999999/reschedule`, gm.cookie, body)).status).toBe(
      404,
    );
  });

  it('validation: past → 422, not a whole minute / bad duration → 400', async () => {
    const { gm, gameId } = await weekly();
    const [s] = await rows(gameId);
    const url = `/api/sessions/${s!.id}/reschedule`;
    const past = await call('post', url, gm.cookie, {
      startsAt: new Date(Math.floor((Date.now() - DAY) / 60_000) * 60_000).toISOString(),
    });
    expect(past.status).toBe(422);
    expect(past.body.error.code).toBe('GAME_IN_PAST');
    expect((await call('post', url, gm.cookie, { startsAt: '2030-01-01T10:00:30Z' })).status).toBe(
      400,
    );
    expect(
      (
        await call('post', url, gm.cookie, {
          startsAt: kyivAt(5).startsAt,
          durationMinutes: 45,
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await call('post', url, gm.cookie, {
          startsAt: kyivAt(5).startsAt,
          durationMinutes: 750,
        })
      ).status,
    ).toBe(400);
  });
});

describe('reschedule to the same time', () => {
  it('nothing changed → 409, answers and events untouched; a new duration is allowed', async () => {
    const { gm, gameId } = await weekly();
    const p = await userWithAge(25);
    await join(gm, gameId, p);
    const [s] = await rows(gameId);
    const url = `/api/sessions/${s!.id}/reschedule`;
    const startsAt = s!.startsAt.toISOString();
    const rsvp = await call('put', `/api/sessions/${s!.id}/rsvp`, p.cookie, { status: 'going' });
    expect(rsvp.status).toBe(200);
    for (const body of [
      { startsAt },
      { startsAt, durationMinutes: s!.durationMinutes, startWindowMinutes: null },
    ]) {
      const r = await call('post', url, gm.cookie, body);
      expect(r.status).toBe(409);
      expect(r.body.error.code).toBe('SESSION_NOT_MOVED');
    }
    const [after] = await rows(gameId);
    expect(after).toMatchObject({ rescheduled: false, startsAt: s!.startsAt });
    expect(await eventsOf('session.rescheduled')).toHaveLength(0);
    expect(
      await db.select().from(sessionRsvp).where(eq(sessionRsvp.sessionId, s!.id)),
    ).toHaveLength(1);
    const longer = await call('post', url, gm.cookie, {
      startsAt,
      durationMinutes: s!.durationMinutes + 60,
    });
    expect(longer.status).toBe(200);
  });
});

describe('POST /api/sessions/:id/cancel', () => {
  it('cancels with a reason; second cancel → 409; event', async () => {
    const { gm, gameId } = await weekly();
    const [s] = await rows(gameId);
    const url = `/api/sessions/${s!.id}/cancel`;
    expect((await call('post', url, gm.cookie, {})).status).toBe(400);
    const res = await call('post', url, gm.cookie, { reason: 'Майстер хворіє' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'cancelled', cancelReason: 'Майстер хворіє' });
    const again = await call('post', url, gm.cookie, { reason: 'ще раз' });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('SESSION_INVALID_STATE');
    // Скасовану не можна перенести.
    const r = await call('post', `/api/sessions/${s!.id}/reschedule`, gm.cookie, {
      startsAt: kyivAt(5).startsAt,
    });
    expect(r.status).toBe(409);
    await call('get', `/api/games/${gameId}/sessions`, gm.cookie);
    expect(await rows(gameId)).toHaveLength(4);
    const ev = await eventsOf('session.cancelled');
    expect(ev).toHaveLength(1);
    expect(ev[0]!.payload).toMatchObject({ gameId, reason: 'Майстер хворіє' });
  });
});

describe('POST /api/sessions/:id/finish', () => {
  it('records attendance and summary; done; event; members see the summary', async () => {
    const { gm, gameId } = await weekly();
    const p1 = await userWithAge(25);
    const p2 = await userWithAge(25);
    await join(gm, gameId, p1);
    await join(gm, gameId, p2);
    const [s] = await rows(gameId);
    await moveToPast(s!.id);
    const res = await call('post', `/api/sessions/${s!.id}/finish`, gm.cookie, {
      attendance: [
        { publicId: p1.publicId, present: true },
        { publicId: p2.publicId, present: false },
      ],
      summary: 'Герої дісталися замку',
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'done', summary: 'Герої дісталися замку' });
    expect(res.body.doneAt).toEqual(expect.any(String));
    const att = await db
      .select()
      .from(sessionAttendance)
      .where(eq(sessionAttendance.sessionId, s!.id));
    expect(new Map(att.map((a) => [a.userId, a.present]))).toEqual(
      new Map([
        [p1.id, true],
        [p2.id, false],
      ]),
    );
    const list = await call('get', `/api/games/${gameId}/sessions`, p1.cookie);
    expect(list.body.find((x: SessionDto) => x.id === s!.id).summary).toBe('Герої дісталися замку');
    const ev = await eventsOf('session.done');
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ entityType: 'session', entityId: s!.id });
    const again = await call('post', `/api/sessions/${s!.id}/finish`, gm.cookie, {
      attendance: [],
    });
    expect(again.status).toBe(409);
  });

  it('unknown or former member in attendance → 400; future session → 409; member → 403', async () => {
    const { gm, gameId } = await weekly();
    const p = await userWithAge(25);
    const stranger = await userWithAge(25);
    await join(gm, gameId, p);
    const [s, s2] = await rows(gameId);
    await moveToPast(s!.id);
    const bad = await call('post', `/api/sessions/${s!.id}/finish`, gm.cookie, {
      attendance: [{ publicId: stranger.publicId, present: true }],
    });
    expect(bad.status).toBe(400);
    expect(
      (await call('post', `/api/sessions/${s!.id}/finish`, p.cookie, { attendance: [] })).status,
    ).toBe(403);
    const future = await call('post', `/api/sessions/${s2!.id}/finish`, gm.cookie, {
      attendance: [],
    });
    expect(future.status).toBe(409);
    expect(future.body.error.code).toBe('SESSION_INVALID_STATE');
    expect(await db.select().from(sessionAttendance)).toHaveLength(0);
  });
});

describe('PUT /api/games/:id/schedule (Review Focus 4)', () => {
  it('Tue → Thu: deletes future plain Tue sessions, keeps rescheduled and done, creates Thu', async () => {
    const gm = await userWithAge(30);
    // Найближчий вівторок (≥ 2 доби) і четвер після нього.
    let d = 2;
    while (kyivAt(d).weekday !== 1) d++;
    const tue = kyivAt(d);
    const thu = kyivAt(d + 2);
    const gameId = await createGame(gm.cookie, { startsAt: tue.startsAt, weekdays: [1] }, true);
    const before = await rows(gameId);
    expect(before.length).toBeGreaterThanOrEqual(3);
    const [t1, t2, t3] = before;
    const moved = kyivAt(d + 1, 20).startsAt;
    const rs = await call('post', `/api/sessions/${t1!.id}/reschedule`, gm.cookie, {
      startsAt: moved,
    });
    expect(rs.status).toBe(200);
    await db
      .update(gameSessions)
      .set({ status: 'done', doneAt: new Date() })
      .where(eq(gameSessions.id, t2!.id));
    await db
      .update(gameSessions)
      .set({ status: 'cancelled', cancelReason: 'свято' })
      .where(eq(gameSessions.id, t3!.id));

    const res = await call('put', `/api/games/${gameId}/schedule`, gm.cookie, {
      recurrence: 'weekly',
      weekdays: [3],
      startsAt: thu.startsAt,
      durationMinutes: 180,
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      recurrence: 'weekly',
      weekdays: [3],
      startsAt: thu.startsAt,
      durationMinutes: 180,
    });
    const after = await rows(gameId);
    const ids = new Set(after.map((r) => r.id));
    expect(ids.has(t1!.id) && ids.has(t2!.id) && ids.has(t3!.id)).toBe(true);
    const plain = after.filter((r) => ![t1!.id, t2!.id, t3!.id].includes(r.id));
    expect(plain.length).toBeGreaterThanOrEqual(3);
    for (const r of plain) {
      const z = toZoned(r.startsAt, TZ);
      expect([z.weekday, z.hour, r.durationMinutes, r.status]).toEqual([3, 19, 180, 'scheduled']);
    }
    expect(plain[0]!.startsAt.toISOString()).toBe(thu.startsAt);
    // Жодного неперенесеного вівторка не лишилось.
    expect(
      after.filter(
        (r) => !r.rescheduled && r.status === 'scheduled' && toZoned(r.startsAt, TZ).weekday === 1,
      ),
    ).toEqual([]);
    // Повторний GET нічого не дублює.
    await call('get', `/api/games/${gameId}/sessions`, gm.cookie);
    expect(await rows(gameId)).toHaveLength(after.length);
    const ev = await eventsOf('game.rule_changed');
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ userId: gm.id, entityType: 'game', entityId: gameId });
  });

  it('member → 403; oneshot → 409; invalid weekdays → 400; past startsAt → 422', async () => {
    const { gm, gameId, first } = await weekly();
    const p = await userWithAge(25);
    await join(gm, gameId, p);
    const body = {
      recurrence: 'weekly',
      weekdays: [first.weekday],
      startsAt: first.startsAt,
      durationMinutes: 240,
    };
    expect((await call('put', `/api/games/${gameId}/schedule`, p.cookie, body)).status).toBe(403);
    const wrong = await call('put', `/api/games/${gameId}/schedule`, gm.cookie, {
      ...body,
      weekdays: [(first.weekday + 1) % 7],
    });
    expect(wrong.status).toBe(400);
    const past = await call('put', `/api/games/${gameId}/schedule`, gm.cookie, {
      ...body,
      startsAt: new Date(Math.floor((Date.now() - 7 * DAY) / 60_000) * 60_000).toISOString(),
      weekdays: [toZoned(new Date(Date.now() - 7 * DAY), TZ).weekday],
    });
    expect(past.status).toBe(422);
    const one = await oneshot();
    const o = await call('put', `/api/games/${one.gameId}/schedule`, one.gm.cookie, body);
    expect(o.status).toBe(409);
  });
});

describe('oneshot', () => {
  it('finishing the game marks its session done', async () => {
    const { gm, gameId } = await oneshot();
    await call('post', `/api/games/${gameId}/start`, gm.cookie);
    const f = await call('post', `/api/games/${gameId}/finish`, gm.cookie);
    expect(f.status).toBe(200);
    const [s] = await rows(gameId);
    expect(s).toMatchObject({ status: 'done' });
    expect(s!.doneAt).not.toBeNull();
    const ev = await eventsOf('session.done');
    expect(ev.map((e) => e.entityId)).toEqual([s!.id]);
  });

  it('PATCH of startsAt in recruiting moves the single session', async () => {
    const { gm, gameId } = await oneshot();
    const to = kyivAt(6).startsAt;
    const res = await call('patch', `/api/games/${gameId}`, gm.cookie, { startsAt: to });
    expect(res.status).toBe(200);
    const r = await rows(gameId);
    expect(r.map((x) => x.startsAt.toISOString())).toEqual([to]);
  });

  it('convert to campaign: allowed for oneshot (recruiting/started), campaign → 409', async () => {
    const { gm, gameId } = await oneshot();
    const p = await userWithAge(25);
    await join(gm, gameId, p);
    const next = kyivAt(3);
    const body = { recurrence: 'weekly', weekdays: [next.weekday], startsAt: next.startsAt };
    expect(
      (await call('post', `/api/games/${gameId}/convert-to-campaign`, p.cookie, body)).status,
    ).toBe(403);
    expect(
      (
        await call('post', `/api/games/${gameId}/convert-to-campaign`, gm.cookie, {
          ...body,
          recurrence: 'none',
          weekdays: [],
        })
      ).status,
    ).toBe(400);
    const res = await call('post', `/api/games/${gameId}/convert-to-campaign`, gm.cookie, body);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ kind: 'campaign', recurrence: 'weekly' });
    const [g] = await db.select().from(games).where(eq(games.id, gameId));
    expect(g!.kind).toBe('campaign');
    expect(await rows(gameId)).toHaveLength(4);
    const ev = await eventsOf('game.converted_to_campaign');
    expect(ev).toHaveLength(1);
    const again = await call('post', `/api/games/${gameId}/convert-to-campaign`, gm.cookie, body);
    expect(again.status).toBe(409);

    // started ваншот теж можна перетворити; чернетку — ні.
    const s = await oneshot();
    await call('post', `/api/games/${s.gameId}/start`, s.gm.cookie);
    expect(
      (await call('post', `/api/games/${s.gameId}/convert-to-campaign`, s.gm.cookie, body)).status,
    ).toBe(200);
    const draft = await createGame(s.gm.cookie, {
      kind: 'oneshot',
      recurrence: 'none',
      weekdays: [],
    });
    expect(
      (await call('post', `/api/games/${draft}/convert-to-campaign`, s.gm.cookie, body)).status,
    ).toBe(409);
    // Поле kind і далі заблоковане в PATCH.
    const lock = await call('patch', `/api/games/${s.gameId}`, s.gm.cookie, { kind: 'oneshot' });
    expect(lock.status).toBe(409);
    expect(
      await db
        .select()
        .from(gameSessions)
        .where(and(eq(gameSessions.gameId, s.gameId), eq(gameSessions.status, 'scheduled'))),
    ).toHaveLength(4);
  });
});

describe('game kind changes after publish (oneshot → module/campaign, module → campaign)', () => {
  it('convert to module: oneshot becomes a module with the new rule; the event names the kinds', async () => {
    const { gm, gameId } = await oneshot();
    const next = kyivAt(3);
    const body = { recurrence: 'weekly', weekdays: [next.weekday], startsAt: next.startsAt };
    const res = await call('post', `/api/games/${gameId}/convert-to-campaign`, gm.cookie, {
      ...body,
      kind: 'module',
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ kind: 'module', recurrence: 'weekly' });
    expect(await rows(gameId)).toHaveLength(4);
    const ev = (await eventsOf('game.converted_to_campaign')).filter((e) => e.entityId === gameId);
    expect(ev).toHaveLength(1);
    expect(ev[0]!.payload).toMatchObject({ fromKind: 'oneshot', toKind: 'module' });
    // Уже модуль — повторне перетворення ваншота неможливе.
    const again = await call('post', `/api/games/${gameId}/convert-to-campaign`, gm.cookie, body);
    expect(again.status).toBe(409);
  });

  it('schedule change refuses a kind in the body', async () => {
    const { gm, gameId, first } = await weekly();
    const res = await call('put', `/api/games/${gameId}/schedule`, gm.cookie, {
      recurrence: 'weekly',
      weekdays: [first.weekday],
      startsAt: first.startsAt,
      kind: 'module',
    });
    expect(res.status).toBe(400);
    const [g] = await db.select().from(games).where(eq(games.id, gameId));
    expect(g!.kind).toBe('campaign');
  });

  it('module → campaign keeps sessions and members; only the GM; other kinds → 409', async () => {
    const { gm, gameId } = await weekly({ kind: 'module' });
    const p = await userWithAge(25);
    await join(gm, gameId, p);
    const before = await rows(gameId);
    expect(
      (await call('post', `/api/games/${gameId}/kind`, p.cookie, { kind: 'campaign' })).status,
    ).toBe(403);
    expect(
      (await call('post', `/api/games/${gameId}/kind`, gm.cookie, { kind: 'module' })).status,
    ).toBe(400);
    const res = await call('post', `/api/games/${gameId}/kind`, gm.cookie, { kind: 'campaign' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ kind: 'campaign' });
    expect((await rows(gameId)).map((r) => [r.id, r.status, r.startsAt.getTime()])).toEqual(
      before.map((r) => [r.id, r.status, r.startsAt.getTime()]),
    );
    const ev = (await eventsOf('game.converted_to_campaign')).filter((e) => e.entityId === gameId);
    expect(ev[0]!.payload).toMatchObject({ fromKind: 'module', toKind: 'campaign' });
    // Уже кампанія → 409; ваншот → 409 (для нього — convert-to-campaign).
    expect(
      (await call('post', `/api/games/${gameId}/kind`, gm.cookie, { kind: 'campaign' })).status,
    ).toBe(409);
    const one = await oneshot();
    expect(
      (await call('post', `/api/games/${one.gameId}/kind`, one.gm.cookie, { kind: 'campaign' }))
        .status,
    ).toBe(409);
  });

  it('module → campaign works while paused, not in draft or after finish', async () => {
    const { gm, gameId } = await weekly({ kind: 'module' });
    await call('post', `/api/games/${gameId}/start`, gm.cookie);
    const paused = await call('post', `/api/games/${gameId}/pause`, gm.cookie, {
      reason: 'vacation',
    });
    expect(paused.status).toBe(200);
    const res = await call('post', `/api/games/${gameId}/kind`, gm.cookie, { kind: 'campaign' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ kind: 'campaign', status: 'paused' });

    const draft = await createGame(gm.cookie, {
      kind: 'module',
      startsAt: kyivAt(4).startsAt,
      weekdays: [kyivAt(4).weekday],
    });
    expect(
      (await call('post', `/api/games/${draft}/kind`, gm.cookie, { kind: 'campaign' })).status,
    ).toBe(409);
    const done = await weekly({ kind: 'module' });
    await call('post', `/api/games/${done.gameId}/start`, done.gm.cookie);
    await call('post', `/api/games/${done.gameId}/finish`, done.gm.cookie);
    expect(
      (await call('post', `/api/games/${done.gameId}/kind`, done.gm.cookie, { kind: 'campaign' }))
        .status,
    ).toBe(409);
  });
});

describe('oneshot: rescheduling its session moves the game date (CODE-01/02)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });
  /** «Зараз» бекенду без зміни таймерів (БД і HTTP працюють далі). */
  const setNow = (at: Date) => vi.useFakeTimers({ toFake: ['Date'], now: at });

  const reschedule = (id: number, cookie: string, body: object) =>
    call('post', `/api/sessions/${id}/reschedule`, cookie, body);
  const gameRow = async (id: number) => (await db.select().from(games).where(eq(games.id, id)))[0]!;
  const searchIds = async (body: object = {}): Promise<number[]> => {
    const res = await call('post', '/api/games/search', undefined, body);
    expect(res.status).toBe(200);
    return res.body.items.map((g: { id: number }) => g.id);
  };
  const rsvps = (sessionId: number) =>
    db.select().from(sessionRsvp).where(eq(sessionRsvp.sessionId, sessionId));

  /** Ваншот через 3 доби, єдину сесію перенесено; учасник відповів на новий час. */
  async function moved(to: string) {
    const { gm, gameId } = await oneshot();
    const p = await userWithAge(25);
    await join(gm, gameId, p);
    const [s] = await rows(gameId);
    const res = await reschedule(s!.id, gm.cookie, { startsAt: to });
    expect(res.status).toBe(200);
    const r = await call('put', `/api/sessions/${s!.id}/rsvp`, p.cookie, { status: 'going' });
    expect(r.status).toBe(200);
    return { gm, p, gameId, sessionId: s!.id, old: s!.startsAt };
  }

  it('date, duration, window and the rule slot follow the session; no duplicate session', async () => {
    const to = kyivAt(8).startsAt;
    const { gm, gameId } = await oneshot({ startWindowMinutes: 60 });
    const [s] = await rows(gameId);
    const res = await reschedule(s!.id, gm.cookie, {
      startsAt: to,
      durationMinutes: 180,
      startWindowMinutes: 120,
    });
    expect(res.status).toBe(200);
    expect(await gameRow(gameId)).toMatchObject({
      startsAt: new Date(to),
      durationMinutes: 180,
      startWindowMinutes: 120,
    });
    const list = await call('get', `/api/games/${gameId}/sessions`, gm.cookie);
    expect(list.body).toHaveLength(1);
    const [after] = await rows(gameId);
    expect(after).toMatchObject({ id: s!.id, ruleStartsAt: new Date(to), rescheduled: true });
    const game = await call('get', `/api/games/${gameId}`, gm.cookie);
    expect(game.body).toMatchObject({
      startsAt: to,
      nextSessionAt: to,
      nextSessionWindowMinutes: 120,
    });
    // Без полів тривалості й вікна вони лишаються.
    const again = kyivAt(9).startsAt;
    expect((await reschedule(s!.id, gm.cookie, { startsAt: again })).status).toBe(200);
    expect(await gameRow(gameId)).toMatchObject({
      startsAt: new Date(again),
      durationMinutes: 180,
      startWindowMinutes: 120,
    });
    const p = await userWithAge(25);
    await join(gm, gameId, p);
    // Зайнятість: один інтервал, за новим часом.
    const busy = await gameBusyIntervals(
      deps,
      p.id,
      new Date(Date.now()),
      new Date(Date.now() + 60 * DAY),
    );
    expect(busy.map((b) => b.start.toISOString())).toEqual([again]);
  });

  it('a later duration or window edit keeps the new date, the session and the answers', async () => {
    const to = kyivAt(8).startsAt;
    const { gm, gameId, sessionId } = await moved(to);
    const d = await call('patch', `/api/games/${gameId}`, gm.cookie, { durationMinutes: 180 });
    expect(d.status).toBe(200);
    const w = await call('patch', `/api/games/${gameId}`, gm.cookie, { startWindowMinutes: 60 });
    expect(w.status).toBe(200);
    expect(w.body.startsAt).toBe(to);
    const r = await rows(gameId);
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({
      id: sessionId,
      startsAt: new Date(to),
      status: 'scheduled',
      durationMinutes: 180,
      startWindowMinutes: 60,
    });
    expect((await rsvps(sessionId)).map((x) => x.status)).toEqual(['going']);
  });

  it('not rescheduled: a duration edit keeps the answers; a new date replaces the session', async () => {
    const { gm, gameId } = await oneshot();
    const p = await userWithAge(25);
    await join(gm, gameId, p);
    const [s] = await rows(gameId);
    await call('put', `/api/sessions/${s!.id}/rsvp`, p.cookie, { status: 'going' });
    await call('patch', `/api/games/${gameId}`, gm.cookie, { durationMinutes: 180 });
    expect((await rows(gameId)).map((x) => [x.id, x.durationMinutes])).toEqual([[s!.id, 180]]);
    expect(await rsvps(s!.id)).toHaveLength(1);
    const to = kyivAt(6).startsAt;
    await call('patch', `/api/games/${gameId}`, gm.cookie, { startsAt: to, durationMinutes: 240 });
    const r = await rows(gameId);
    expect(r.map((x) => [x.startsAt.toISOString(), x.durationMinutes])).toEqual([[to, 240]]);
    expect(await db.select().from(sessionRsvp)).toHaveLength(0);
  });

  it('after the old date passed the duration is editable (no 422 GAME_IN_PAST)', async () => {
    const to = kyivAt(8).startsAt;
    const { gm, gameId, sessionId, old } = await moved(to);
    setNow(new Date(old.getTime() + DAY));
    const res = await call('patch', `/api/games/${gameId}`, gm.cookie, { durationMinutes: 180 });
    expect(res.status).toBe(200);
    expect((await rows(gameId)).map((x) => [x.id, x.startsAt.toISOString()])).toEqual([
      [sessionId, to],
    ]);
  });

  it('search, date filter, sort, calendar fit and sitemap use the new date', async () => {
    const to = kyivAt(8);
    const { gameId, old } = await moved(to.startsAt);
    const other = await oneshot({ startsAt: kyivAt(5).startsAt });
    expect(await searchIds({ sort: 'soonest' })).toEqual([other.gameId, gameId]);
    const around = (iso: string) => ({
      dateFrom: new Date(Date.parse(iso) - 3_600_000).toISOString(),
      dateTo: new Date(Date.parse(iso) + 3_600_000).toISOString(),
    });
    expect(await searchIds(around(to.startsAt))).toEqual([gameId]);
    expect(await searchIds(around(old.toISOString()))).toEqual([]);
    const free = (weekday: number) => ({
      calendar: {
        mode: 'custom',
        availability: {
          timezone: TZ,
          slots: [{ weekday, startMin: 18 * 60, endMin: 24 * 60 }],
          busyDates: [],
        },
      },
    });
    expect(await searchIds(free(to.weekday))).toEqual([gameId]);
    expect(await searchIds(free(toZoned(old, TZ).weekday))).toEqual([]);

    // Стара дата минула — гра далі в пошуку й sitemap; після нової — ні.
    setNow(new Date(old.getTime() + DAY));
    await redis.flushdb();
    expect(await searchIds()).toContain(gameId);
    expect((await request(app).get('/sitemap.xml')).text).toContain(`/games/${gameId}<`);
    setNow(new Date(Date.parse(to.startsAt) + DAY));
    await redis.flushdb();
    expect(await searchIds()).not.toContain(gameId);
    expect((await request(app).get('/sitemap.xml')).text).not.toContain(`/games/${gameId}<`);
  });

  it('moved earlier: the game leaves search once it was played', async () => {
    const to = kyivAt(1).startsAt;
    const { gameId, old } = await moved(to);
    setNow(new Date((Date.parse(to) + old.getTime()) / 2));
    expect(await searchIds()).not.toContain(gameId);
  });

  it('pinning to a past time inside the window moves the game date too', async () => {
    const { gm, gameId } = await oneshot({ startWindowMinutes: 120 });
    const [s] = await rows(gameId);
    const pin = new Date(s!.startsAt.getTime() + 30 * 60_000);
    setNow(new Date(pin.getTime() + 60 * 60_000));
    const res = await reschedule(s!.id, gm.cookie, {
      startsAt: pin.toISOString(),
      startWindowMinutes: null,
    });
    expect(res.status).toBe(200);
    expect(await gameRow(gameId)).toMatchObject({ startsAt: pin, startWindowMinutes: null });
    const list = await call('get', `/api/games/${gameId}/sessions`, gm.cookie);
    expect(list.body).toHaveLength(1);
  });

  it('campaign: rescheduling one session does not touch the rule', async () => {
    const { gm, gameId, first } = await weekly();
    const [s] = await rows(gameId);
    await reschedule(s!.id, gm.cookie, { startsAt: kyivAt(3).startsAt, durationMinutes: 180 });
    expect(await gameRow(gameId)).toMatchObject({
      startsAt: new Date(first.startsAt),
      durationMinutes: 240,
    });
    expect((await rows(gameId))[0]!.ruleStartsAt!.toISOString()).toBe(first.startsAt);
  });

  it('after a reschedule, convert to campaign at the same date does not duplicate the session', async () => {
    const to = kyivAt(8);
    const { gm, gameId } = await moved(to.startsAt);
    const res = await call('post', `/api/games/${gameId}/convert-to-campaign`, gm.cookie, {
      recurrence: 'weekly',
      weekdays: [to.weekday],
      startsAt: to.startsAt,
    });
    expect(res.status).toBe(200);
    const starts = (await rows(gameId)).map((r) => r.startsAt.getTime());
    expect(new Set(starts).size).toBe(starts.length);
    expect(starts[0]).toBe(Date.parse(to.startsAt));
  });

  it('concurrent reschedules: no deadlock, the game date equals the session date', async () => {
    const { gm, gameId } = await oneshot();
    const [s] = await rows(gameId);
    const results = await Promise.all([
      ...[5, 6, 7, 8].map((d) =>
        reschedule(s!.id, gm.cookie, { startsAt: kyivAt(d).startsAt, durationMinutes: 180 }),
      ),
      call('get', `/api/games/${gameId}/sessions`, gm.cookie),
    ]);
    expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    const r = await rows(gameId);
    expect(r).toHaveLength(1);
    expect((await gameRow(gameId)).startsAt).toEqual(r[0]!.startsAt);
    expect(r[0]!.ruleStartsAt).toEqual(r[0]!.startsAt);
  });
});

describe('game end cancels future sessions (R4)', () => {
  it('finishing a campaign: future scheduled (incl. rescheduled) → cancelled, past and done kept', async () => {
    const { gm, gameId } = await weekly();
    await call('post', `/api/games/${gameId}/start`, gm.cookie);
    const [s1, s2, s3, s4] = await rows(gameId);
    await moveToPast(s1!.id);
    await db
      .update(gameSessions)
      .set({ status: 'done', doneAt: new Date() })
      .where(eq(gameSessions.id, s2!.id));
    await call('post', `/api/sessions/${s3!.id}/reschedule`, gm.cookie, {
      startsAt: kyivAt(12, 20).startsAt,
    });
    const f = await call('post', `/api/games/${gameId}/finish`, gm.cookie);
    expect(f.status).toBe(200);
    expect(f.body.nextSessionAt).toBeNull();
    const byId = new Map((await rows(gameId)).map((r) => [r.id, r]));
    expect(byId.get(s1!.id)!.status).toBe('scheduled');
    expect(byId.get(s2!.id)!.status).toBe('done');
    for (const s of [s3!, s4!]) {
      expect(byId.get(s.id)).toMatchObject({ status: 'cancelled', cancelReason: 'game_finished' });
    }
    const ev = await eventsOf('session.cancelled');
    expect(ev.map((e) => e.entityId).sort()).toEqual([s3!.id, s4!.id].sort());
    for (const e of ev) expect(e.payload).toMatchObject({ gameId, reason: 'game_finished' });
  });

  it('cancelling a game cancels its future sessions with game_cancelled', async () => {
    const { gm, gameId } = await weekly();
    expect((await call('post', `/api/games/${gameId}/cancel`, gm.cookie)).status).toBe(200);
    const r = await rows(gameId);
    expect(r).toHaveLength(4);
    for (const s of r) {
      expect(s).toMatchObject({ status: 'cancelled', cancelReason: 'game_cancelled' });
    }
    expect(await eventsOf('session.cancelled')).toHaveLength(4);
  });

  it('deleting the GM account cancels the future sessions of their games', async () => {
    const { gm, gameId } = await weekly();
    await deleteAccount(deps, gm.id);
    const r = await rows(gameId);
    expect(r).toHaveLength(4);
    for (const s of r) {
      expect(s).toMatchObject({ status: 'cancelled', cancelReason: 'game_cancelled' });
    }
    expect(await eventsOf('session.cancelled')).toHaveLength(4);
  });

  describe('cancelling a oneshot cancels its session whatever its time', () => {
    const past = (ms: number) => new Date(Math.floor((Date.now() - ms) / 60_000) * 60_000);

    it.each([
      ['the window has begun', { startWindowMinutes: 180 }],
      ['the exact start has passed', {}],
    ])('%s → cancelled, one event with the time', async (_, patch) => {
      const { gm, gameId } = await oneshot(patch);
      const [s] = await rows(gameId);
      const startsAt = past(3_600_000);
      await db.update(gameSessions).set({ startsAt }).where(eq(gameSessions.id, s!.id));
      expect((await call('post', `/api/games/${gameId}/cancel`, gm.cookie)).status).toBe(200);
      expect((await rows(gameId))[0]).toMatchObject({
        status: 'cancelled',
        cancelReason: 'game_cancelled',
      });
      expect(await eventsOf('session.cancelled')).toHaveLength(1);
      const [ev] = await eventsOf('game.cancelled');
      expect(ev!.payload).toMatchObject({ startsAt: startsAt.toISOString(), ...patch });
    });

    it('GM account deletion: the begun session is cancelled too', async () => {
      const { gm, gameId } = await oneshot({ startWindowMinutes: 180 });
      const [s] = await rows(gameId);
      await moveToPast(s!.id);
      await deleteAccount(deps, gm.id);
      expect((await rows(gameId))[0]).toMatchObject({
        status: 'cancelled',
        cancelReason: 'game_cancelled',
      });
    });

    it('a done session and a past campaign session are kept; no time in those events', async () => {
      const one = await oneshot();
      const [s] = await rows(one.gameId);
      await moveToPast(s!.id);
      await db
        .update(gameSessions)
        .set({ status: 'done', doneAt: new Date() })
        .where(eq(gameSessions.id, s!.id));
      await call('post', `/api/games/${one.gameId}/cancel`, one.gm.cookie);
      expect((await rows(one.gameId))[0]).toMatchObject({ status: 'done', cancelReason: null });

      const camp = await weekly();
      const [c] = await rows(camp.gameId);
      await moveToPast(c!.id);
      await call('post', `/api/games/${camp.gameId}/cancel`, camp.gm.cookie);
      const kept = (await rows(camp.gameId)).find((r) => r.id === c!.id);
      expect(kept).toMatchObject({ status: 'scheduled', cancelReason: null });
      const ev = await eventsOf('game.cancelled');
      expect(ev).toHaveLength(2);
      for (const e of ev) expect(e.payload).not.toHaveProperty('startsAt');
    });
  });

  it('oneshot far beyond the window: session exists from publish; finish marks it done', async () => {
    const { gm, gameId } = await oneshot({ startsAt: kyivAt(45).startsAt });
    const [s] = await rows(gameId);
    expect(s).toMatchObject({ status: 'scheduled' });
    await call('post', `/api/games/${gameId}/start`, gm.cookie);
    await call('post', `/api/games/${gameId}/finish`, gm.cookie);
    const after = await rows(gameId);
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ id: s!.id, status: 'done' });
    expect(await eventsOf('session.cancelled')).toHaveLength(0);
  });
});

describe('nextSessionAt from materialized sessions (R4)', () => {
  it('rescheduled next session shows the new time; cancelled one is skipped', async () => {
    const { gm, gameId } = await weekly();
    const [s1, s2] = await rows(gameId);
    const next = async () => {
      const g = await call('get', `/api/games/${gameId}`, gm.cookie);
      const mine = await call('get', '/api/games/mine', gm.cookie);
      const card = mine.body.find((c: { id: number }) => c.id === gameId);
      expect(card.nextSessionAt).toBe(g.body.nextSessionAt);
      return g.body.nextSessionAt as string | null;
    };
    expect(await next()).toBe(s1!.startsAt.toISOString());
    const moved = kyivAt(1, 10).startsAt;
    await call('post', `/api/sessions/${s1!.id}/reschedule`, gm.cookie, { startsAt: moved });
    expect(await next()).toBe(moved);
    await call('post', `/api/sessions/${s1!.id}/cancel`, gm.cookie, { reason: 'хворію' });
    expect(await next()).toBe(s2!.startsAt.toISOString());
  });

  it('all materialized sessions cancelled → first rule slot after them', async () => {
    const { gm, gameId, first } = await weekly();
    for (const s of await rows(gameId)) {
      await call('post', `/api/sessions/${s.id}/cancel`, gm.cookie, { reason: 'відпустка' });
    }
    const g = await call('get', `/api/games/${gameId}`, gm.cookie);
    // П'ятий тиждень від першої сесії — у той самий місцевий час.
    const z = toZoned(new Date(new Date(first.startsAt).getTime() + 28 * DAY), TZ);
    const expected = zonedToUtc(
      { year: z.year, month: z.month, day: z.day, hour: 19, minute: 0 },
      TZ,
    );
    expect(g.body.nextSessionAt).toBe(expected.toISOString());
  });
});

describe('PATCH of the schedule on a published game (R4)', () => {
  afterEach(() => {
    patchHooks.beforeWrite = undefined;
    ruleHooks.beforeWrite = undefined;
  });

  it('started oneshot: past startsAt → 422; moving it leaves a single session', async () => {
    const { gm, gameId } = await oneshot();
    await call('post', `/api/games/${gameId}/start`, gm.cookie);
    const [s] = await rows(gameId);
    await moveToPast(s!.id);
    const past = await call('patch', `/api/games/${gameId}`, gm.cookie, {
      startsAt: new Date(Math.floor((Date.now() - DAY) / 60_000) * 60_000).toISOString(),
    });
    expect(past.status).toBe(422);
    const to = kyivAt(5).startsAt;
    const ok = await call('patch', `/api/games/${gameId}`, gm.cookie, { startsAt: to });
    expect(ok.status).toBe(200);
    const r = await rows(gameId);
    expect(r.map((x) => [x.startsAt.toISOString(), x.status])).toEqual([[to, 'scheduled']]);
  });

  it('a oneshot whose session is done cannot be moved → 409', async () => {
    const { gm, gameId } = await oneshot();
    const [s] = await rows(gameId);
    await db
      .update(gameSessions)
      .set({ status: 'done', doneAt: new Date() })
      .where(eq(gameSessions.id, s!.id));
    const to = kyivAt(6).startsAt;
    const r = await call('patch', `/api/games/${gameId}`, gm.cookie, { startsAt: to });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('SESSION_INVALID_STATE');
  });

  it('started campaign: rule change with a past anchor → 422', async () => {
    const { gm, gameId, first } = await weekly();
    await call('post', `/api/games/${gameId}/start`, gm.cookie);
    await db
      .update(games)
      .set({ startsAt: new Date(Date.parse(first.startsAt) - 14 * DAY) })
      .where(eq(games.id, gameId));
    const bad = await call('patch', `/api/games/${gameId}`, gm.cookie, { durationMinutes: 180 });
    expect(bad.status).toBe(422);
    expect(bad.body.error.code).toBe('GAME_IN_PAST');
  });

  it('PATCH merges onto the fresh row (no lost update from a concurrent rule change)', async () => {
    const { gm, gameId } = await weekly();
    const sched = kyivAt(3);
    patchHooks.beforeWrite = async (id) => {
      const r = await call('put', `/api/games/${id}/schedule`, gm.cookie, {
        recurrence: 'weekly',
        weekdays: [sched.weekday],
        startsAt: sched.startsAt,
      });
      expect(r.status).toBe(200);
    };
    const res = await call('patch', `/api/games/${gameId}`, gm.cookie, { title: 'Нова назва' });
    expect(res.status).toBe(200);
    const [g] = await db.select().from(games).where(eq(games.id, gameId));
    expect(g!.title).toBe('Нова назва');
    expect(g!.startsAt!.toISOString()).toBe(sched.startsAt);
    expect(g!.weekdays).toEqual([sched.weekday]);
  });

  it('PUT /schedule re-reads the game under lock (concurrent duration change kept)', async () => {
    const { gm, gameId } = await weekly();
    const sched = kyivAt(3);
    ruleHooks.beforeWrite = async (id) => {
      await db.update(games).set({ durationMinutes: 180 }).where(eq(games.id, id));
    };
    const res = await call('put', `/api/games/${gameId}/schedule`, gm.cookie, {
      recurrence: 'weekly',
      weekdays: [sched.weekday],
      startsAt: sched.startsAt,
    });
    expect(res.status).toBe(200);
    const [g] = await db.select().from(games).where(eq(games.id, gameId));
    expect(g!.durationMinutes).toBe(180);
    const fresh = (await rows(gameId)).filter((r) => r.status === 'scheduled');
    expect(fresh.length).toBeGreaterThan(0);
    for (const r of fresh) expect(r.durationMinutes).toBe(180);
  });

  it('oneshot: cancelled session, moved away and back to the same time → scheduled again', async () => {
    const { gm, gameId } = await oneshot();
    const [s] = await rows(gameId);
    const original = s!.startsAt.toISOString();
    await db
      .update(gameSessions)
      .set({ status: 'cancelled', cancelReason: 'хворію' })
      .where(eq(gameSessions.id, s!.id));
    const away = await call('patch', `/api/games/${gameId}`, gm.cookie, {
      startsAt: kyivAt(6).startsAt,
    });
    expect(away.status).toBe(200);
    const back = await call('patch', `/api/games/${gameId}`, gm.cookie, { startsAt: original });
    expect(back.status).toBe(200);
    const r = await rows(gameId);
    expect(r.map((x) => [x.startsAt.toISOString(), x.status])).toEqual([[original, 'scheduled']]);
  });
});

describe('rule change keeps sessions with notes', () => {
  const notePath = (sessionId: number) => `/api/sessions/${sessionId}/notes/private`;
  async function writeNote(cookie: string, sessionId: number, body: string) {
    const res = await call('put', notePath(sessionId), cookie, { body, version: 0 });
    expect(res.status).toBe(200);
  }

  it('PUT /schedule: a noted session is cancelled (rule_changed), its slot regenerated', async () => {
    const { gm, gameId, first } = await weekly();
    const p = await userWithAge(25);
    await join(gm, gameId, p);
    const [s1, s2] = await rows(gameId);
    await writeNote(p.cookie, s2!.id, 'Не забути кубики');

    // Той самий слот (лише тривалість) — новий s2-слот не має впертись в UNIQUE.
    const res = await call('put', `/api/games/${gameId}/schedule`, gm.cookie, {
      recurrence: 'weekly',
      weekdays: [first.weekday],
      startsAt: first.startsAt,
      durationMinutes: 180,
    });
    expect(res.status).toBe(200);
    const after = await rows(gameId);
    const old = after.find((r) => r.id === s2!.id);
    expect(old).toMatchObject({
      status: 'cancelled',
      cancelReason: 'rule_changed',
      ruleStartsAt: null,
    });
    // Сесія без нотаток видалена.
    expect(after.some((r) => r.id === s1!.id)).toBe(false);
    const scheduled = after.filter((r) => r.status === 'scheduled');
    expect(scheduled).toHaveLength(4);
    for (const r of scheduled) expect(r.durationMinutes).toBe(180);
    expect(scheduled.some((r) => r.startsAt.getTime() === s2!.startsAt.getTime())).toBe(true);

    const note = await call('get', notePath(s2!.id), p.cookie);
    expect(note.status).toBe(200);
    expect(note.body.body).toBe('Не забути кубики');
    const list = await call('get', `/api/games/${gameId}/sessions`, p.cookie);
    expect(list.body.find((x: SessionDto) => x.id === s2!.id)).toMatchObject({
      status: 'cancelled',
      cancelReason: 'rule_changed',
    });
    // Повторна матеріалізація не дублює й не «впізнає» скасовану.
    expect(await rows(gameId)).toHaveLength(after.length);
    const ev = await eventsOf('session.cancelled');
    expect(ev.map((e) => e.entityId)).toEqual([s2!.id]);
    expect(ev[0]!.payload).toMatchObject({ gameId, reason: 'rule_changed' });

    // Зайнятість: скасована не рахується, слот не подвоєний.
    const busy = await gameBusyIntervals(
      deps,
      p.id,
      new Date(Date.now()),
      new Date(Date.now() + 60 * DAY),
    );
    expect(busy.some((b) => b.sessionId === s2!.id)).toBe(false);
    const atS2 = busy.filter((b) => b.start.getTime() === s2!.startsAt.getTime());
    expect(atS2).toHaveLength(1);
    const starts = busy.map((b) => b.start.getTime());
    expect(new Set(starts).size).toBe(starts.length);

    // Ще одна зміна правила не чіпає скасовану сесію з нотаткою.
    const again = await call('put', `/api/games/${gameId}/schedule`, gm.cookie, {
      recurrence: 'weekly',
      weekdays: [first.weekday],
      startsAt: first.startsAt,
      durationMinutes: 240,
    });
    expect(again.status).toBe(200);
    const third = await rows(gameId);
    expect(third.find((r) => r.id === s2!.id)).toMatchObject({
      status: 'cancelled',
      cancelReason: 'rule_changed',
    });
    expect(third.filter((r) => r.status === 'scheduled')).toHaveLength(4);
  });

  it('oneshot PATCH: noted session kept as cancelled; moving back to its time still works', async () => {
    const { gm, gameId } = await oneshot();
    const p = await userWithAge(25);
    await join(gm, gameId, p);
    const [s] = await rows(gameId);
    const original = s!.startsAt.toISOString();
    await writeNote(p.cookie, s!.id, 'План на ваншот');
    const away = await call('patch', `/api/games/${gameId}`, gm.cookie, {
      startsAt: kyivAt(6).startsAt,
    });
    expect(away.status).toBe(200);
    let r = await rows(gameId);
    expect(r.find((x) => x.id === s!.id)).toMatchObject({
      status: 'cancelled',
      cancelReason: 'rule_changed',
      ruleStartsAt: null,
    });
    expect(r.filter((x) => x.status === 'scheduled')).toHaveLength(1);
    const back = await call('patch', `/api/games/${gameId}`, gm.cookie, { startsAt: original });
    expect(back.status).toBe(200);
    r = await rows(gameId);
    // Порядок — за часом, далі за id: стара (скасована) раніше.
    expect(r.map((x) => [x.startsAt.toISOString(), x.status])).toEqual([
      [original, 'cancelled'],
      [original, 'scheduled'],
    ]);
    expect((await call('get', `/api/sessions/${s!.id}/notes/private`, p.cookie)).body.body).toBe(
      'План на ваншот',
    );
    // Завершення гри закриває лише дійсну сесію.
    await call('post', `/api/games/${gameId}/start`, gm.cookie);
    expect((await call('post', `/api/games/${gameId}/finish`, gm.cookie)).status).toBe(200);
    const done = await rows(gameId);
    expect(done.find((x) => x.id === s!.id)!.status).toBe('cancelled');
    expect(done.filter((x) => x.status === 'done')).toHaveLength(1);
  });

  it('convert to campaign keeps the noted oneshot session as cancelled', async () => {
    const { gm, gameId } = await oneshot();
    const p = await userWithAge(25);
    await join(gm, gameId, p);
    const [s] = await rows(gameId);
    await writeNote(p.cookie, s!.id, 'Нотатка ваншота');
    const next = kyivAt(4);
    const res = await call('post', `/api/games/${gameId}/convert-to-campaign`, gm.cookie, {
      recurrence: 'weekly',
      weekdays: [next.weekday],
      startsAt: next.startsAt,
    });
    expect(res.status).toBe(200);
    const r = await rows(gameId);
    expect(r.find((x) => x.id === s!.id)).toMatchObject({
      status: 'cancelled',
      cancelReason: 'rule_changed',
    });
    expect(r.filter((x) => x.status === 'scheduled')).toHaveLength(4);
    expect((await call('get', `/api/sessions/${s!.id}/notes/private`, p.cookie)).body.body).toBe(
      'Нотатка ваншота',
    );
  });
});

describe('oneshot: cancelled session can be moved; its session cannot be cancelled', () => {
  const reschedule = (id: number, cookie: string, body: object) =>
    call('post', `/api/sessions/${id}/reschedule`, cookie, body);
  const cancelDirect = (id: number) =>
    db
      .update(gameSessions)
      .set({ status: 'cancelled', cancelReason: 'хворію' })
      .where(eq(gameSessions.id, id));

  it('cancel on a oneshot session → 409 ONESHOT_SESSION_CANCEL; session and events untouched', async () => {
    const { gm, gameId } = await oneshot();
    const [s] = await rows(gameId);
    const res = await call('post', `/api/sessions/${s!.id}/cancel`, gm.cookie, { reason: 'ні' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('ONESHOT_SESSION_CANCEL');
    expect((await rows(gameId))[0]).toMatchObject({ status: 'scheduled', cancelReason: null });
    expect(await eventsOf('session.cancelled')).toHaveLength(0);
  });

  it('cancelled oneshot session → rescheduled: scheduled, no reason, game date follows, event', async () => {
    const { gm, gameId } = await oneshot();
    const p = await userWithAge(25);
    await join(gm, gameId, p);
    const [s] = await rows(gameId);
    await cancelDirect(s!.id);
    const to = kyivAt(9).startsAt;
    const res = await reschedule(s!.id, gm.cookie, { startsAt: to });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'scheduled', cancelReason: null, startsAt: to });
    const [row] = await rows(gameId);
    expect(row).toMatchObject({ status: 'scheduled', rescheduled: true });
    expect(row!.ruleStartsAt!.toISOString()).toBe(to);
    const [g] = await db.select().from(games).where(eq(games.id, gameId));
    expect(g!.startsAt!.toISOString()).toBe(to);
    expect(await eventsOf('session.rescheduled')).toHaveLength(1);
  });

  it('reviving into the past → 422; the session stays cancelled', async () => {
    const { gm, gameId } = await oneshot();
    const [s] = await rows(gameId);
    await cancelDirect(s!.id);
    const res = await reschedule(s!.id, gm.cookie, {
      startsAt: new Date(Math.floor((Date.now() - 3_600_000) / 60_000) * 60_000).toISOString(),
    });
    expect(res.status).toBe(422);
    expect((await rows(gameId))[0]!.status).toBe('cancelled');
  });

  it('a cancelled campaign session still cannot be moved → 409 SESSION_INVALID_STATE', async () => {
    const { gm, gameId } = await weekly();
    const [s] = await rows(gameId);
    await cancelDirect(s!.id);
    const res = await reschedule(s!.id, gm.cookie, { startsAt: kyivAt(9).startsAt });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('SESSION_INVALID_STATE');
  });

  it('cancelled game: its cancelled session cannot be revived', async () => {
    const { gm, gameId } = await oneshot();
    const [s] = await rows(gameId);
    expect((await call('post', `/api/games/${gameId}/cancel`, gm.cookie)).status).toBe(200);
    const res = await reschedule(s!.id, gm.cookie, { startsAt: kyivAt(9).startsAt });
    expect(res.status).toBe(409);
    expect((await rows(gameId))[0]!.status).toBe('cancelled');
  });

  it('revive racing with cancelling the game never leaves a scheduled session in a cancelled game', async () => {
    for (let i = 0; i < 3; i++) {
      const { gm, gameId } = await oneshot();
      const [s] = await rows(gameId);
      await cancelDirect(s!.id);
      const [a, b] = await Promise.all([
        reschedule(s!.id, gm.cookie, { startsAt: kyivAt(9).startsAt }),
        call('post', `/api/games/${gameId}/cancel`, gm.cookie),
      ]);
      expect([a.status, b.status]).toContain(200);
      const [g] = await db.select().from(games).where(eq(games.id, gameId));
      const [row] = await rows(gameId);
      if (g!.status === 'cancelled') expect(row!.status).toBe('cancelled');
    }
  });

  it.each(['scheduled', 'done'] as const)(
    'another %s session exists → 409 SESSION_INVALID_STATE; the cancelled one is untouched',
    async (status) => {
      const { gm, gameId } = await oneshot();
      const [s] = await rows(gameId);
      await cancelDirect(s!.id);
      await db.insert(gameSessions).values({
        gameId,
        startsAt: new Date(kyivAt(status === 'done' ? -2 : 5).startsAt),
        durationMinutes: 180,
        status,
        origin: 'manual',
      });
      const res = await reschedule(s!.id, gm.cookie, { startsAt: kyivAt(9).startsAt });
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('SESSION_INVALID_STATE');
      expect((await rows(gameId)).find((x) => x.id === s!.id)).toMatchObject({
        status: 'cancelled',
        cancelReason: 'хворію',
        startsAt: s!.startsAt,
      });
      expect(await eventsOf('session.rescheduled')).toHaveLength(0);
    },
  );

  it('reviving clears RSVP: members answer the new time again', async () => {
    const { gm, gameId } = await oneshot();
    const p = await userWithAge(25);
    await join(gm, gameId, p);
    const [s] = await rows(gameId);
    const rsvps = () => db.select().from(sessionRsvp).where(eq(sessionRsvp.sessionId, s!.id));
    expect(
      (await call('put', `/api/sessions/${s!.id}/rsvp`, p.cookie, { status: 'going' })).status,
    ).toBe(200);
    await cancelDirect(s!.id);
    expect(await rsvps()).toHaveLength(1);
    const res = await reschedule(s!.id, gm.cookie, { startsAt: kyivAt(9).startsAt });
    expect(res.status).toBe(200);
    expect(await rsvps()).toHaveLength(0);
  });

  it('a revived session gets a reminder for the new time (none while cancelled)', async () => {
    const { gm, gameId } = await oneshot();
    const [s] = await rows(gameId);
    await cancelDirect(s!.id);
    const to = kyivAt(9).startsAt;
    const runAt = new Date(new Date(to).getTime() - 60 * 60_000);
    expect(await sendReminders(deps, runAt, runAt)).toHaveLength(0);
    expect((await reschedule(s!.id, gm.cookie, { startsAt: to })).status).toBe(200);
    const sent = await sendReminders(deps, runAt, runAt);
    expect(sent.length).toBeGreaterThan(0);
  });
});
