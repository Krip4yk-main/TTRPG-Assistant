import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { MANUAL_SESSIONS_MAX, toZoned, zonedToUtc } from '@nri/shared';
import { createApp } from '../../src/app.js';
import { events, gameMembers, games, gameSessions } from '../../src/db/schema/index.js';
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
afterAll(() => closeDeps(deps));

const TZ = 'Europe/Kyiv';
/** `hour`:00 за Києвом через `days` діб. */
function kyivAt(days: number, hour = 19) {
  const z = toZoned(new Date(Date.now() + days * 86_400_000), TZ);
  const start = zonedToUtc({ year: z.year, month: z.month, day: z.day, hour, minute: 0 }, TZ);
  return { startsAt: start.toISOString(), weekday: z.weekday };
}

/** Щотижнева кампанія з першою сесією через 2 доби. */
async function weekly() {
  const gm = await userWithAge(30);
  const first = kyivAt(2);
  const id = await createGame(
    gm.cookie,
    { startsAt: first.startsAt, weekdays: [first.weekday] },
    true,
  );
  return { gm, id };
}
const add = (id: number, cookie: string, patch: object = {}) =>
  call('post', `/api/games/${id}/sessions`, cookie, {
    startsAt: kyivAt(4).startsAt,
    durationMinutes: 150,
    ...patch,
  });
const member = (gameId: number, userId: number, role: 'player' | 'co_gm') =>
  db.insert(gameMembers).values({ gameId, userId, role });

describe('нова майбутня сесія поза розкладом (План 94)', () => {
  it('майстер додає: розклад той самий, учасникам подія, гравець бачить', async () => {
    const { gm, id } = await weekly();
    const player = await userWithAge(25);
    await member(id, player.id, 'player');
    const [before] = await db.select().from(games).where(eq(games.id, id));
    const res = await add(id, gm.cookie, { startWindowMinutes: 60 });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      startsAt: kyivAt(4).startsAt,
      durationMinutes: 150,
      startWindowMinutes: 60,
      status: 'scheduled',
      origin: 'manual',
    });
    const [after] = await db.select().from(games).where(eq(games.id, id));
    expect(after!.startsAt).toEqual(before!.startsAt);
    expect(after!.recurrence).toBe(before!.recurrence);
    expect(after!.durationMinutes).toBe(before!.durationMinutes);
    const list = await call('get', `/api/games/${id}/sessions`, player.cookie);
    expect(list.body.map((s: { id: number }) => s.id)).toContain(res.body.id);
    const sent = await db.select().from(events).where(eq(events.type, 'session.created'));
    expect(sent.map((e) => e.entityId)).toEqual([res.body.id]);
  });

  it('права: співмайстер може, гравець і сторонній — ні', async () => {
    const { id } = await weekly();
    const co = await userWithAge(25);
    const player = await userWithAge(25);
    const stranger = await userWithAge(25);
    await member(id, co.id, 'co_gm');
    await member(id, player.id, 'player');
    expect((await add(id, co.cookie)).status).toBe(201);
    expect((await add(id, player.cookie)).status).toBe(403);
    expect((await add(id, stranger.cookie)).status).toBe(403);
  });

  it('відмова: минуле, ваншот, гра не набирає й не йде, хибне тіло', async () => {
    const { gm, id } = await weekly();
    expect((await add(id, gm.cookie, { startsAt: kyivAt(-1).startsAt })).body.error.code).toBe(
      'GAME_IN_PAST',
    );
    expect((await add(id, gm.cookie, { durationMinutes: 45 })).status).toBe(400);
    for (const patch of [
      { kind: 'oneshot' },
      { status: 'draft' },
      { status: 'paused' },
      { status: 'finished' },
      { status: 'cancelled' },
    ]) {
      await db
        .update(games)
        .set({ kind: 'campaign', status: 'started', ...patch } as never)
        .where(eq(games.id, id));
      expect((await add(id, gm.cookie)).status, JSON.stringify(patch)).toBe(409);
    }
    expect((await add(999_999, gm.cookie)).status).toBe(404);
  });

  it('той самий час зайнятий: і сесією, і ще не створеним слотом розкладу; скасований — вільний', async () => {
    const { gm, id } = await weekly();
    const code = async (startsAt: string) =>
      (await add(id, gm.cookie, { startsAt })).body.error?.code;
    expect(await code(kyivAt(2).startsAt)).toBe('SESSION_TIME_TAKEN');
    // Далі за 4 тижні сесій ще немає, але розклад їх створить.
    expect(await code(kyivAt(2 + 7 * 8).startsAt)).toBe('SESSION_TIME_TAKEN');
    expect(await code(kyivAt(3 + 7 * 8).startsAt)).toBeUndefined();
    expect(await code(kyivAt(3 + 7 * 8).startsAt)).toBe('SESSION_TIME_TAKEN');
    const slot = new Date(kyivAt(9).startsAt);
    await db
      .update(gameSessions)
      .set({ status: 'cancelled', cancelReason: 'хворію' })
      .where(and(eq(gameSessions.gameId, id), eq(gameSessions.startsAt, slot)));
    expect(await code(slot.toISOString())).toBeUndefined();
  });

  it('водночас — не більше за межу майбутніх доданих сесій', async () => {
    const { gm, id } = await weekly();
    await db.insert(gameSessions).values(
      Array.from({ length: MANUAL_SESSIONS_MAX }, (_, i) => ({
        gameId: id,
        startsAt: new Date(new Date(kyivAt(3, 8).startsAt).getTime() + i * 60_000),
        durationMinutes: 60,
        origin: 'manual' as const,
      })),
    );
    const res = await add(id, gm.cookie);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION');
  });
});
