import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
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

/** Одна проведена сесія в минулому — гра вже йде. */
const doneSession = (gameId: number) => {
  const at = new Date(Date.now() - 3 * 86_400_000);
  return db.insert(gameSessions).values({
    gameId,
    origin: 'manual',
    startsAt: at,
    ruleStartsAt: at,
    durationMinutes: 240,
    status: 'done',
    doneAt: at,
  });
};

const briefingNotes = async (userId: number) =>
  (await db.select().from(notifications).where(eq(notifications.userId, userId))).filter(
    (n) => n.type === 'game.new_member_briefing',
  );

const members = async (gameId: number, cookie: string) =>
  (await call('get', `/api/games/${gameId}/members`, cookie)).body as {
    publicId: string;
    briefingDue?: true;
  }[];

describe('Новий гравець посеред гри (План 69)', () => {
  it('after a played session: the GM sees the hint and gets one notification; «Готово» clears it', async () => {
    const gm = await userWithAge(30, 'Master');
    const gameId = await createGame(gm.cookie, {}, true);
    const first = await userWithAge(25, 'First');
    await join(gm, gameId, first);
    expect((await members(gameId, gm.cookie))[0]).not.toHaveProperty('briefingDue');
    await doneSession(gameId);
    const late = await userWithAge(25, 'Late');
    await join(gm, gameId, late);
    const list = await members(gameId, gm.cookie);
    expect(list.find((m) => m.publicId === late.publicId)?.briefingDue).toBe(true);
    // Гравцям позначки не видно.
    expect(JSON.stringify(await members(gameId, late.cookie))).not.toContain('briefingDue');
    const notes = await briefingNotes(gm.id);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({
      category: 'members',
      entityType: 'game',
      entityId: gameId,
      payload: expect.objectContaining({
        gameId,
        actor: { publicId: late.publicId, nickname: 'Late' },
      }),
    });
    // Лише майстер знімає позначку.
    const path = `/api/games/${gameId}/members/${late.publicId}/briefed`;
    expect((await call('post', path, late.cookie)).status).toBe(403);
    expect((await call('post', path, gm.cookie)).status).toBe(204);
    expect((await call('post', path, gm.cookie)).status).toBe(204);
    expect(JSON.stringify(await members(gameId, gm.cookie))).not.toContain('briefingDue');
  });

  it('a oneshot never gets the hint', async () => {
    const gm = await userWithAge(30);
    const gameId = await createGame(
      gm.cookie,
      { kind: 'oneshot', recurrence: 'none', weekdays: [] },
      true,
    );
    await doneSession(gameId);
    const p = await userWithAge(25);
    await join(gm, gameId, p).catch(() => undefined);
    expect(JSON.stringify(await members(gameId, gm.cookie))).not.toContain('briefingDue');
    expect(await briefingNotes(gm.id)).toHaveLength(0);
  });
});

describe('«Радий новачкам» і фільтр «Для новачків» (План 69)', () => {
  it('the profile flag is saved, shown publicly, on the game page and drives the search filter', async () => {
    const gm = await userWithAge(30, 'Kind');
    const other = await userWithAge(30, 'Strict');
    const welcoming = await createGame(gm.cookie, { experience: 'any' }, true);
    const forVets = await createGame(gm.cookie, { experience: 'experienced' }, true);
    const beginner = await createGame(other.cookie, { experience: 'beginner' }, true);
    const plain = await createGame(other.cookie, { experience: 'any' }, true);
    const p = await call('patch', '/api/me/profile', gm.cookie, { welcomesNewcomers: true });
    expect(p.status).toBe(200);
    expect(p.body.welcomesNewcomers).toBe(true);
    const pub = await call('get', `/api/users/${gm.publicId}`);
    expect(pub.body.welcomesNewcomers).toBe(true);
    expect((await call('get', `/api/users/${other.publicId}`)).body).not.toHaveProperty(
      'welcomesNewcomers',
    );
    expect((await call('get', `/api/games/${welcoming}`)).body.gmWelcomesNewcomers).toBe(true);
    expect((await call('get', `/api/games/${plain}`)).body).not.toHaveProperty(
      'gmWelcomesNewcomers',
    );
    const viewer = await userWithAge(25);
    const res = await call('post', '/api/games/search', viewer.cookie, { newcomers: true });
    expect(res.status).toBe(200);
    const ids = (res.body.items as { id: number }[]).map((g) => g.id).sort();
    expect(ids).toEqual([welcoming, beginner].sort());
    expect(ids).not.toContain(forVets);
  });
});
