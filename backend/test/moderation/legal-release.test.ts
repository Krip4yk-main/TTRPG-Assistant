import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { eq, getTableColumns, is } from 'drizzle-orm';
import { MySqlTable } from 'drizzle-orm/mysql-core';
import { createApp } from '../../src/app.js';
import {
  complaints,
  games,
  gameTakedowns,
  guestReports,
  legalAcceptances,
  moderationLog,
  notifications,
  users,
} from '../../src/db/schema/index.js';
import * as schema from '../../src/db/schema/index.js';
import { closeDeps, createUser, resetDb, testDeps } from '../helpers.js';
import { harness } from '../games/fixtures.js';
import { ratingFixtures } from '../ratings/fixtures.js';

const deps = await testDeps();
const { db, redis } = deps;
const app = createApp(deps);
const { login, call, createGame } = harness(deps, app);
const fx = ratingFixtures(db);

beforeEach(async () => {
  await redis.flushdb();
  await resetDb(db);
});
afterAll(async () => {
  await redis.flushdb();
  await closeDeps(deps);
});

async function user(nickname: string, role: 'user' | 'moderator' | 'admin' | 'owner' = 'user') {
  const u = await createUser(db, { nickname, role, birthDate: '1990-01-01' });
  return { ...u, cookie: await login(u.id) };
}
const types = async (userId: number) =>
  (
    await db
      .select()
      .from(notifications)
      .where(eq(notifications.userId, userId))
      .orderBy(notifications.id)
  ).map((n) => [n.type, n.payload]);

describe('urgent complaints', () => {
  it('first in the new queue across pages, staff who see them are told at once', async () => {
    const mod = await user('Mod', 'moderator');
    const other = await user('Mod2', 'moderator');
    const admin = await user('Admin', 'admin');
    const gm = await user('GM');
    const a = await user('A');
    const gameId = await fx.game(gm.id);
    const modGame = await fx.game(mod.id);
    const send = (id: number, reason: string) =>
      call('post', '/api/complaints', a.cookie, { targetGameId: id, reason });
    for (const r of ['minor_threat', 'scam', 'copyright', 'other']) {
      expect((await send(gameId, r)).status).toBe(201);
    }
    expect((await send(modGame, 'copyright')).status).toBe(201);
    const seen: string[] = [];
    let cursor: number | null = null;
    do {
      const res = await call(
        'get',
        `/api/admin/complaints?status=new&limit=1${cursor ? `&cursor=${cursor}` : ''}`,
        other.cookie,
      );
      seen.push(...(res.body.items as { reason: string }[]).map((c) => c.reason));
      cursor = res.body.nextCursor as number | null;
    } while (cursor !== null);
    expect(seen).toEqual(['copyright', 'minor_threat', 'other', 'scam']);
    expect((await types(mod.id)).map(([t]) => t)).toEqual(['complaint.urgent', 'complaint.urgent']);
    // Скаргу на гру модератора бачить лише адмін.
    expect(await types(admin.id)).toHaveLength(3);
    expect(await types(admin.id)).toContainEqual([
      'complaint.urgent',
      { complaintReason: 'copyright' },
    ]);
    expect(await types(gm.id)).toEqual([]);
  });
});

describe('game content', () => {
  const cover = 'https://img.example/a.png';

  it('removed with a reason, the gm is told and cannot put it back; restored by staff', async () => {
    const mod = await user('Mod', 'moderator');
    const gm = await user('GM');
    const a = await user('A');
    const id = await createGame(gm.cookie, { description: 'Чужий текст' }, true);
    await db.update(games).set({ coverUrl: cover }).where(eq(games.id, id));
    await call('post', '/api/complaints', a.cookie, { targetGameId: id, reason: 'copyright' });
    const queue = await call('get', '/api/admin/complaints', mod.cookie);
    expect(queue.body.items[0].targetGame.content).toEqual({
      present: ['cover', 'description'],
      removed: [],
    });
    const remove = (part: string) =>
      call('post', `/api/admin/games/${id}/content/remove`, mod.cookie, { part, reason: 'Скарга' });
    expect((await remove('cover')).body).toEqual({ present: ['description'], removed: ['cover'] });
    expect((await remove('description')).body).toEqual({
      present: [],
      removed: ['cover', 'description'],
    });
    expect((await remove('cover')).status).toBe(409);
    const [g] = await db.select().from(games).where(eq(games.id, id));
    expect([g!.coverUrl, g!.description]).toEqual([null, '']);
    expect((await types(gm.id)).map(([t]) => t)).toEqual([
      'game.content_removed',
      'game.content_removed',
    ]);
    const patch = (body: object) => call('patch', `/api/games/${id}`, gm.cookie, body);
    const back = await patch({ description: 'Чужий текст' });
    expect([back.status, back.body.error.code]).toEqual([422, 'CONTENT_REMOVED']);
    expect((await patch({ description: 'Свій текст' })).status).toBe(200);
    const restore = (part: string) =>
      call('post', `/api/admin/games/${id}/content/restore`, mod.cookie, { part });
    expect((await restore('cover')).body).toEqual({
      present: ['cover', 'description'],
      removed: ['description'],
    });
    // Нове майстра лишається, старе знову дозволено.
    expect((await restore('description')).status).toBe(200);
    expect((await restore('description')).status).toBe(409);
    const [after] = await db.select().from(games).where(eq(games.id, id));
    expect([after!.coverUrl, after!.description]).toEqual([cover, 'Свій текст']);
    expect((await patch({ description: 'Чужий текст' })).status).toBe(200);
    expect((await db.select().from(moderationLog)).map((l) => l.action)).toEqual([
      'game_content_remove',
      'game_content_remove',
      'game_content_restore',
      'game_content_restore',
    ]);
  });

  it('not a user, not on a peer, not on a draft', async () => {
    const mod = await user('Mod', 'moderator');
    const peer = await user('Peer', 'moderator');
    const gm = await user('GM');
    const draft = await createGame(gm.cookie, {});
    const open = await createGame(gm.cookie, {}, true);
    const peers = await createGame(peer.cookie, {}, true);
    const remove = (cookie: string | undefined, id: number) =>
      call('post', `/api/admin/games/${id}/content/remove`, cookie, {
        part: 'description',
        reason: 'x',
      });
    expect((await remove(undefined, open)).status).toBe(401);
    expect((await remove(gm.cookie, open)).status).toBe(403);
    expect((await remove(mod.cookie, peers)).status).toBe(403);
    expect((await remove(peer.cookie, peers)).status).toBe(403);
    expect((await remove(mod.cookie, draft)).status).toBe(404);
    expect(await db.select().from(gameTakedowns)).toEqual([]);
  });
});

describe('reports without an account', () => {
  const body = {
    reason: 'copyright',
    pageUrl: 'https://nri.example/games/1?token=abc',
    message: 'Це моя картинка',
    contact: 'author@example.org',
  };

  it('stored, staff told, processed once; bots and bad input are ignored', async () => {
    const mod = await user('Mod', 'moderator');
    const gm = await user('GM');
    expect((await call('post', '/api/reports', undefined, body)).status).toBe(201);
    expect(
      (await call('post', '/api/reports', undefined, { ...body, reason: 'other' })).status,
    ).toBe(201);
    expect((await call('post', '/api/reports', undefined, { ...body, website: 'x' })).status).toBe(
      201,
    );
    expect(
      (await call('post', '/api/reports', undefined, { ...body, message: 'мало' })).status,
    ).toBe(400);
    expect(await db.select().from(guestReports)).toHaveLength(2);
    expect(await types(mod.id)).toEqual([
      ['complaint.urgent', { guest: true, complaintReason: 'copyright' }],
      ['report.guest', {}],
    ]);
    expect((await call('get', '/api/admin/reports', gm.cookie)).status).toBe(403);
    const list = await call('get', '/api/admin/reports?status=new', mod.cookie);
    expect(list.body.items.map((r: { reason: string }) => r.reason)).toEqual([
      'other',
      'copyright',
    ]);
    const id = list.body.items[1].id as number;
    const done = await call('post', `/api/admin/reports/${id}/process`, mod.cookie, {
      note: 'Прибрано',
    });
    expect(done.body).toMatchObject({ status: 'processed', note: 'Прибрано' });
    expect(done.body.processedBy.nickname).toBe('Mod');
    expect((await call('post', `/api/admin/reports/${id}/process`, mod.cookie, {})).status).toBe(
      409,
    );
  });

  it('five an hour from one address', async () => {
    for (let i = 0; i < 5; i++) {
      expect((await call('post', '/api/reports', undefined, body)).status).toBe(201);
    }
    expect((await call('post', '/api/reports', undefined, body)).status).toBe(429);
  });
});

it('“blocked” is for signed-in people only', async () => {
  const gm = await user('GM');
  const a = await user('A');
  const id = await createGame(gm.cookie, {}, true);
  await db.update(users).set({ isBanned: true }).where(eq(users.id, gm.id));
  const game = (cookie?: string) => call('get', `/api/games/${id}`, cookie);
  const profile = (cookie?: string) => call('get', `/api/users/${gm.publicId}`, cookie);
  expect((await game(a.cookie)).body.gm.blocked).toBe(true);
  expect((await game()).body.gm).not.toHaveProperty('blocked');
  expect((await profile(a.cookie)).body.blocked).toBe(true);
  expect((await profile()).body).not.toHaveProperty('blocked');
});

it('staff accept confidentiality once; others have nothing to accept', async () => {
  const mod = await user('Mod', 'moderator');
  const a = await user('A');
  const me = (cookie: string) => call('get', '/api/me', cookie);
  expect((await me(mod.cookie)).body.staffPending).toBe(true);
  expect((await me(a.cookie)).body.staffPending).toBe(false);
  const accept = (version: string) =>
    call('post', '/api/me/legal', mod.cookie, { doc: 'staff', version });
  expect((await accept('2000-01-01')).status).toBe(400);
  expect((await accept('2026-12-01')).body.staffPending).toBe(false);
  expect(await db.select().from(legalAcceptances)).toHaveLength(1);
});

describe('my data', () => {
  it('every table about a person is exported or left out on purpose', () => {
    const source = readFileSync(
      new URL('../../src/users/export.service.ts', import.meta.url),
      'utf8',
    );
    // Журнали, службові позначки й те, що складене з уже вивантаженого; відбитки — не дані людини.
    const internal = [
      'events',
      'gameBans',
      'identityTombstones',
      'moderationDigestLog',
      'publishedRatings',
      'ratingReminderLog',
      'reminderLog',
      'rsvpDeclineNotices',
      'calendarReminders',
      'telegramOutbox',
    ];
    const missing = Object.entries(schema)
      .filter(([, t]) => is(t, MySqlTable))
      .filter(([, t]) =>
        Object.keys(getTableColumns(t as MySqlTable)).some((c) =>
          ['userId', 'gmUserId', 'raterId', 'reporterId'].includes(c),
        ),
      )
      .map(([name]) => name)
      .filter((name) => !internal.includes(name) && !source.includes(`.from(${name})`));
    expect(missing).toEqual([]);
  });

  it('own data only, without secrets and other people', async () => {
    const a = await user('A');
    const b = await user('B');
    const gm = await user('GM');
    const id = await createGame(a.cookie, {}, true);
    const gmGame = await fx.game(gm.id);
    await db.insert(complaints).values([
      { reporterId: a.id, targetGameId: gmGame, reason: 'other', message: 'моя скарга' },
      { reporterId: b.id, targetUserId: a.id, reason: 'scam', message: 'чужа скарга' },
    ]);
    const res = await call('get', '/api/me/export', a.cookie);
    expect(res.status).toBe(200);
    expect(res.headers['content-disposition']).toMatch(/nri-data-\d{4}-\d\d-\d\d\.json/);
    expect(res.headers['cache-control']).toBe('no-store');
    const data = JSON.parse(res.text) as Record<string, unknown[]> & { account: object };
    expect(data.account).toMatchObject({ nickname: 'A', birthDate: '1990-01-01' });
    expect(data.gamesAsMaster).toHaveLength(1);
    expect(data.gamesAsMaster![0]).toMatchObject({ id, address: 'вул. Таємна, 1' });
    expect(data.complaints).toHaveLength(1);
    expect(res.text).not.toContain('чужа скарга');
    expect(res.text).not.toMatch(/tokenHash|urlEnc|passwordHash/);
    expect((await call('get', '/api/me/export')).status).toBe(401);
    for (let i = 0; i < 4; i++) await call('get', '/api/me/export', a.cookie);
    expect((await call('get', '/api/me/export', a.cookie)).status).toBe(429);
  });
});
