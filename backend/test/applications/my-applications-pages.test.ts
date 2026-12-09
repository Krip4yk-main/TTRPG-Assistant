import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  MY_APPLICATIONS_PAGE,
  type ApplicationStatus,
  type MyApplicationDto,
  type MyApplicationsOverviewDto,
} from '@nri/shared';
import { createApp } from '../../src/app.js';
import { gameApplications } from '../../src/db/schema/index.js';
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

/** Заявки гравця прямо в базу: `n` штук зі статусом на одну гру, старіші — першими. */
async function seed(gameId: number, userId: number, status: ApplicationStatus, n: number) {
  for (let i = 0; i < n; i++) {
    await db.insert(gameApplications).values({
      gameId,
      userId,
      status,
      answers: [],
      constraints: [],
      warningsAcceptedAt: new Date(),
    });
  }
}

describe('GET /api/me/applications (pages)', () => {
  it('overview: every live one, the first page of each finished status, cursors for the rest', async () => {
    const gm = await userWithAge(30, 'Gm');
    const gameId = await createGame(gm.cookie, {}, true);
    const p = await userWithAge(25, 'Player');
    await seed(gameId, p.id, 'approved', MY_APPLICATIONS_PAGE + 5);
    await seed(gameId, p.id, 'rejected', MY_APPLICATIONS_PAGE + 3);
    await seed(gameId, p.id, 'withdrawn', MY_APPLICATIONS_PAGE);
    await seed(gameId, p.id, 'expired', 2);
    await seed(gameId, p.id, 'pending', 1);

    const res = await call('get', '/api/me/applications/overview', p.cookie);
    expect(res.status).toBe(200);
    const body = res.body as MyApplicationsOverviewDto;
    const count = (s: ApplicationStatus) => body.items.filter((a) => a.status === s).length;
    // Живі — усі (важливі), завершені — перша сторінка.
    expect(count('pending')).toBe(1);
    expect(count('approved')).toBe(MY_APPLICATIONS_PAGE + 5);
    expect(count('rejected')).toBe(MY_APPLICATIONS_PAGE);
    expect(count('withdrawn')).toBe(MY_APPLICATIONS_PAGE);
    expect(count('expired')).toBe(2);
    // Курсор — лише там, де ще є: рівно повна сторінка — без курсора.
    expect(Object.keys(body.more)).toEqual(['rejected']);
    expect(body.totals).toEqual({
      rejected: MY_APPLICATIONS_PAGE + 3,
      withdrawn: MY_APPLICATIONS_PAGE,
      expired: 2,
    });

    const rejected = body.items.filter((a) => a.status === 'rejected');
    expect(rejected.map((a) => a.id)).toEqual([...rejected.map((a) => a.id)].sort((a, b) => b - a));
    const page = await call(
      'get',
      `/api/me/applications/history?status=rejected&before=${body.more.rejected}`,
      p.cookie,
    );
    expect(page.status).toBe(200);
    expect(page.body.nextCursor).toBeNull();
    const rest = page.body.items as MyApplicationDto[];
    expect(rest).toHaveLength(3);
    expect(rest.every((a) => a.status === 'rejected' && a.id < body.more.rejected!)).toBe(true);
    expect(rest[0]!.game.id).toBe(gameId);
  });

  it('history pages go on with cursors; only finished statuses; strangers see only their own', async () => {
    const gm = await userWithAge(30, 'Gm');
    const gameId = await createGame(gm.cookie, {}, true);
    const p = await userWithAge(25, 'Player');
    const other = await userWithAge(25, 'Other');
    await seed(gameId, p.id, 'cancelled', MY_APPLICATIONS_PAGE * 2 + 1);
    await seed(gameId, other.id, 'cancelled', 3);

    const seen: number[] = [];
    let before: number | null = null;
    for (let i = 0; i < 5; i++) {
      const q: string = before === null ? '' : `&before=${before}`;
      const res = await call('get', `/api/me/applications/history?status=cancelled${q}`, p.cookie);
      seen.push(...(res.body.items as MyApplicationDto[]).map((a) => a.id));
      before = res.body.nextCursor;
      if (before === null) break;
    }
    expect(seen).toHaveLength(MY_APPLICATIONS_PAGE * 2 + 1);
    expect(new Set(seen).size).toBe(seen.length);

    for (const bad of [
      'status=pending',
      'status=approved',
      'status=nope',
      'status=rejected&before=0',
    ]) {
      expect((await call('get', `/api/me/applications/history?${bad}`, p.cookie)).status).toBe(400);
    }
    expect((await call('get', '/api/me/applications/overview', '')).status).toBe(401);
  });
});

describe('GET /api/games/:id/applications (GM pages)', () => {
  it('pending and approved — all; reviewed ones page by page; only the GM', async () => {
    const gm = await userWithAge(30, 'Gm');
    const gameId = await createGame(gm.cookie, {}, true);
    const players = [];
    for (let i = 0; i < 3; i++) players.push(await userWithAge(25, `P${i}`));
    await seed(gameId, players[0]!.id, 'pending', 1);
    await seed(gameId, players[1]!.id, 'approved', MY_APPLICATIONS_PAGE + 2);
    await seed(gameId, players[2]!.id, 'rejected', MY_APPLICATIONS_PAGE * 2 + 1);

    const base = `/api/games/${gameId}/applications`;
    const res = await call('get', `${base}/overview`, gm.cookie);
    expect(res.status).toBe(200);
    const count = (s: string) =>
      (res.body.items as { status: string }[]).filter((a) => a.status === s).length;
    expect(count('pending')).toBe(1);
    expect(count('approved')).toBe(MY_APPLICATIONS_PAGE + 2);
    expect(count('rejected')).toBe(MY_APPLICATIONS_PAGE);
    expect(res.body.totals).toEqual({ rejected: MY_APPLICATIONS_PAGE * 2 + 1 });

    const ids = new Set<number>(
      (res.body.items as { id: number; status: string }[])
        .filter((a) => a.status === 'rejected')
        .map((a) => a.id),
    );
    let before: number | null = res.body.more.rejected;
    while (before !== null) {
      const page = await call('get', `${base}/history?status=rejected&before=${before}`, gm.cookie);
      expect(page.status).toBe(200);
      for (const a of page.body.items as { id: number; applicant: { nickname: string } }[]) {
        expect(a.applicant.nickname).toBe('P2');
        ids.add(a.id);
      }
      before = page.body.nextCursor;
    }
    expect(ids.size).toBe(MY_APPLICATIONS_PAGE * 2 + 1);

    expect((await call('get', `${base}/overview`, players[0]!.cookie)).status).toBe(403);
    expect((await call('get', `${base}/history?status=rejected`, players[0]!.cookie)).status).toBe(
      403,
    );
    expect((await call('get', `${base}/history?status=pending`, gm.cookie)).status).toBe(400);
  });
});
