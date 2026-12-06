import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { toZoned, zonedToUtc } from '@nri/shared';
import { createApp } from '../../src/app.js';
import { gameSessions, notifications } from '../../src/db/schema/index.js';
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

type User = Awaited<ReturnType<typeof userWithAge>>;
const APPLY = { warningsAccepted: true, answers: [] as string[] };

async function join(gm: User, gameId: number, p: User): Promise<void> {
  const a = await call('post', `/api/games/${gameId}/applications`, p.cookie, APPLY);
  if (a.status !== 201) throw new Error(`apply ${a.status} ${JSON.stringify(a.body)}`);
  const ok = await call('post', `/api/applications/${a.body.id}/approve`, gm.cookie);
  if (ok.status !== 200) throw new Error(`approve ${ok.status} ${JSON.stringify(ok.body)}`);
}

const coGm = (gameId: number, who: User, cookie: string, on: boolean) =>
  call('post', `/api/games/${gameId}/members/${who.publicId}/co-gm`, cookie, { on });

/** Перша майбутня сесія гри (як її бачить учасник). */
async function nextSession(gameId: number, cookie: string): Promise<number> {
  const res = await call('get', `/api/games/${gameId}/sessions`, cookie);
  const s = (res.body as { id: number; startsAt: string; status: string }[]).find(
    (x) => x.status === 'scheduled' && Date.parse(x.startsAt) > Date.now(),
  );
  return s!.id;
}

/** Щотижнева гра з першою сесією через 2 доби о 19:00 за Києвом. */
function soon() {
  const TZ = 'Europe/Kyiv';
  const z = toZoned(new Date(Date.now() + 2 * 86_400_000), TZ);
  const start = zonedToUtc({ year: z.year, month: z.month, day: z.day, hour: 19, minute: 0 }, TZ);
  return { startsAt: start.toISOString(), weekdays: [z.weekday] };
}

const inTenDays = () => {
  const d = new Date(Date.now() + 10 * 86_400_000);
  d.setUTCSeconds(0, 0);
  return d.toISOString();
};

describe('Співмайстер (План 70)', () => {
  it('the GM assigns one co-GM: visible in the roster, gets a notification; a new one replaces the old', async () => {
    const gm = await userWithAge(30);
    const gameId = await createGame(gm.cookie, {}, true);
    const a = await userWithAge(25, 'Alpha');
    const b = await userWithAge(25, 'Beta');
    await join(gm, gameId, a);
    await join(gm, gameId, b);
    // Лише майстер.
    expect((await coGm(gameId, b, a.cookie, true)).status).toBe(403);
    expect((await coGm(gameId, a, gm.cookie, true)).status).toBe(204);
    const roster = (await call('get', `/api/games/${gameId}/members`, b.cookie)).body as {
      publicId: string;
      coGm?: true;
    }[];
    expect(roster.find((m) => m.publicId === a.publicId)?.coGm).toBe(true);
    expect(roster.find((m) => m.publicId === b.publicId)).not.toHaveProperty('coGm');
    expect((await call('get', `/api/games/${gameId}`, a.cookie)).body.viewer).toMatchObject({
      relation: 'member',
      coGm: true,
    });
    expect((await call('get', `/api/games/${gameId}`, b.cookie)).body.viewer).not.toHaveProperty(
      'coGm',
    );
    const notes = (
      await db.select().from(notifications).where(eq(notifications.userId, a.id))
    ).filter((n) => n.type === 'member.co_gm');
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ category: 'members', entityId: gameId });
    // Повтор — без другого сповіщення; новий співмайстер замінює попереднього.
    expect((await coGm(gameId, a, gm.cookie, true)).status).toBe(204);
    expect((await coGm(gameId, b, gm.cookie, true)).status).toBe(204);
    const after = (await call('get', `/api/games/${gameId}/members`, gm.cookie)).body as {
      publicId: string;
      coGm?: true;
    }[];
    expect(after.filter((m) => m.coGm).map((m) => m.publicId)).toEqual([b.publicId]);
    expect((await coGm(gameId, b, gm.cookie, false)).status).toBe(204);
    expect(
      JSON.stringify((await call('get', `/api/games/${gameId}/members`, gm.cookie)).body),
    ).not.toContain('coGm');
    // Не учасник.
    const stranger = await userWithAge(25);
    expect((await coGm(gameId, stranger, gm.cookie, true)).status).toBe(404);
  });

  it('the co-GM reschedules and cancels sessions, sees common times; cannot finish; a player cannot', async () => {
    const gm = await userWithAge(30);
    const gameId = await createGame(gm.cookie, soon(), true);
    const a = await userWithAge(25);
    const b = await userWithAge(25);
    await join(gm, gameId, a);
    await join(gm, gameId, b);
    const sid = await nextSession(gameId, a.cookie);
    const body = { startsAt: inTenDays() };
    expect((await call('post', `/api/sessions/${sid}/reschedule`, a.cookie, body)).status).toBe(
      403,
    );
    expect((await call('get', `/api/games/${gameId}/common-times`, a.cookie)).status).toBe(403);
    await coGm(gameId, a, gm.cookie, true);
    const moved = await call('post', `/api/sessions/${sid}/reschedule`, a.cookie, body);
    expect(moved.status).toBe(200);
    expect(moved.body.startsAt).toBe(body.startsAt);
    expect((await call('get', `/api/games/${gameId}/common-times`, a.cookie)).status).toBe(200);
    expect(
      (await call('post', `/api/sessions/${sid}/finish`, a.cookie, { attendance: [], summary: '' }))
        .status,
    ).toBe(403);
    expect((await call('post', `/api/sessions/${sid}/reschedule`, b.cookie, body)).status).toBe(
      403,
    );
    const cancelled = await call('post', `/api/sessions/${sid}/cancel`, a.cookie, {
      reason: 'Майстер захворів',
    });
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.status).toBe('cancelled');
    // Сесія, що вже почалась, — лише майстру.
    const sidStarted = await nextSession(gameId, a.cookie);
    await db
      .update(gameSessions)
      .set({ startsAt: new Date(Date.now() - 3_600_000) })
      .where(eq(gameSessions.id, sidStarted));
    expect(
      (await call('post', `/api/sessions/${sidStarted}/cancel`, a.cookie, { reason: 'x' })).status,
    ).toBe(403);
    // Вийшов із гри — прав більше немає.
    await call('post', `/api/games/${gameId}/leave`, a.cookie, { noteForGm: 'Не встигаю' });
    const sid2 = await nextSession(gameId, b.cookie);
    expect((await call('post', `/api/sessions/${sid2}/reschedule`, a.cookie, body)).status).toBe(
      403,
    );
  });
});
