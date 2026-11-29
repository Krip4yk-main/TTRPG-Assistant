import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { and, eq, isNull, like } from 'drizzle-orm';
import { BLOCKLIST_MAX } from '@nri/shared';
import { createApp } from '../../src/app.js';
import {
  events,
  gameApplications,
  gameBans,
  gameMembers,
  games,
  gmBlacklist,
  notifications,
  users,
} from '../../src/db/schema/index.js';
import { dispatchEvents } from '../../src/notifications/dispatcher.js';
import { deleteAccount } from '../../src/users/users.service.js';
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

const APPLY = { warningsAccepted: true, answers: [] as string[] };
type User = Awaited<ReturnType<typeof userWithAge>>;

const apply = (gameId: number, cookie: string) =>
  call('post', `/api/games/${gameId}/applications`, cookie, APPLY);
const ban = (appId: number, cookie: string | undefined, scope: string) =>
  call('post', `/api/applications/${appId}/ban`, cookie, { scope });

async function setup() {
  const gm = await userWithAge(30, 'Майстер');
  const p = await userWithAge(25, 'Заявник');
  const gameId = await createGame(gm.cookie, {}, true);
  return { gm, p, gameId };
}
async function applied(gameId: number, p: User): Promise<number> {
  const a = await apply(gameId, p.cookie);
  if (a.status !== 201) throw new Error(`apply ${a.status} ${JSON.stringify(a.body)}`);
  return a.body.id as number;
}
const row = async (id: number) =>
  (await db.select().from(gameApplications).where(eq(gameApplications.id, id)))[0]!;
const eventsOf = (type: string) => db.select().from(events).where(eq(events.type, type));
const activeOf = (userId: number) =>
  db
    .select()
    .from(gameMembers)
    .where(and(eq(gameMembers.userId, userId), isNull(gameMembers.leftAt)));
/** Кулдаун після відхилення не заважає перевірці, чи гра знову приймає заявку. */
const forgetCooldown = () =>
  db.update(gameApplications).set({ decidedAt: new Date(Date.now() - 2 * 3_600_000) });

describe('POST /api/applications/:id/ban', () => {
  it('scope game: rejected + game ban; other games of the GM stay open', async () => {
    const { gm, p, gameId } = await setup();
    const second = await createGame(gm.cookie, {}, true);
    const id = await applied(gameId, p);
    const other = await applied(second, p);
    const res = await ban(id, gm.cookie, 'game');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id, status: 'rejected', cancelReason: null });
    expect(await row(id)).toMatchObject({ status: 'rejected', decidedBy: gm.id });
    expect((await row(id)).decidedAt).toBeInstanceOf(Date);
    expect((await row(other)).status).toBe('pending');
    expect(await db.select().from(gameBans)).toMatchObject([{ gameId, userId: p.id }]);
    expect(await db.select().from(gmBlacklist)).toEqual([]);
    const again = await apply(gameId, p.cookie);
    expect(again.status).toBe(403);
    expect(again.body.error.code).toBe('BANNED_FROM_GAME');
  });

  it('scope all: blocks and rejects every pending application to this GM only', async () => {
    const { gm, p, gameId } = await setup();
    const second = await createGame(gm.cookie, {}, true);
    const third = await createGame(gm.cookie, {}, true);
    const otherGm = await userWithAge(30);
    const foreign = await createGame(otherGm.cookie, {}, true);
    const bystander = await userWithAge(25);
    const id = await applied(gameId, p);
    const same = await applied(second, p);
    const elsewhere = await applied(foreign, p);
    const theirs = await applied(gameId, bystander);
    const res = await ban(id, gm.cookie, 'all');
    expect(res.status).toBe(200);
    for (const a of [id, same]) {
      expect(await row(a)).toMatchObject({ status: 'rejected', decidedBy: gm.id });
    }
    for (const a of [elsewhere, theirs]) expect((await row(a)).status).toBe('pending');
    expect(await db.select().from(gmBlacklist)).toMatchObject([{ gmUserId: gm.id, userId: p.id }]);
    expect(await db.select().from(gameBans)).toEqual([]);
    const r = await apply(third, p.cookie);
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('GM_BLACKLISTED');
    expect(await eventsOf('application.rejected')).toHaveLength(2);
    expect(await eventsOf('gm.blacklisted')).toHaveLength(1);
  });

  it('scope all does not touch the membership in another game of the GM', async () => {
    const { gm, p, gameId } = await setup();
    const second = await createGame(gm.cookie, {}, true);
    const joined = await applied(second, p);
    expect((await call('post', `/api/applications/${joined}/approve`, gm.cookie)).status).toBe(200);
    expect((await ban(await applied(gameId, p), gm.cookie, 'all')).status).toBe(200);
    expect(await activeOf(p.id)).toHaveLength(1);
    expect((await row(joined)).status).toBe('approved');
  });

  it.each(['game', 'all'])(
    'scope %s: the applicant sees an ordinary rejection and nothing else',
    async (scope) => {
      const { gm, p, gameId } = await setup();
      const plain = await userWithAge(25);
      const banned = await applied(gameId, p);
      const rejected = await applied(gameId, plain);
      await dispatchEvents(deps);
      await db.delete(notifications);
      await ban(banned, gm.cookie, scope);
      await call('post', `/api/applications/${rejected}/reject`, gm.cookie);
      await dispatchEvents(deps);
      const of = (userId: number) =>
        db.select().from(notifications).where(eq(notifications.userId, userId));
      const [mine, theirs] = [await of(p.id), await of(plain.id)];
      expect(mine.map((n) => n.type)).toEqual(['application.rejected']);
      expect(mine[0]!.payload).toEqual({
        ...(theirs[0]!.payload as object),
        applicationId: banned,
      });
      const own = (await call('get', '/api/me/applications', p.cookie)).body[0];
      const other = (await call('get', '/api/me/applications', plain.cookie)).body[0];
      expect(Object.keys(own).sort()).toEqual(Object.keys(other).sort());
      expect(own).toMatchObject({ status: 'rejected', cancelReason: null });
    },
  );

  it('the repeat is idempotent: same state, no second event', async () => {
    const { gm, p, gameId } = await setup();
    const a = await applied(gameId, p);
    for (const scope of ['game', 'game']) {
      expect((await ban(a, gm.cookie, scope)).status).toBe(200);
    }
    expect(await eventsOf('application.rejected')).toHaveLength(1);
    expect(await eventsOf('member.banned')).toHaveLength(1);
    const second = await createGame(gm.cookie, {}, true);
    const b = await applied(second, p);
    const first = await ban(b, gm.cookie, 'all');
    expect((await ban(b, gm.cookie, 'all')).body).toEqual(first.body);
    expect(await eventsOf('gm.blacklisted')).toHaveLength(1);
    expect(await eventsOf('application.rejected')).toHaveLength(2);
  });

  it('scope all for an already blocked person rejects the rest of the pending applications', async () => {
    const { gm, p, gameId } = await setup();
    const second = await createGame(gm.cookie, {}, true);
    const a = await applied(gameId, p);
    const b = await applied(second, p);
    // Відхилено, потім заблоковано з профілю: друга заявка лишається `pending`.
    await call('post', `/api/applications/${a}/reject`, gm.cookie);
    await call('post', `/api/me/blacklist/${p.publicId}`, gm.cookie);
    expect((await row(b)).status).toBe('pending');
    expect((await ban(a, gm.cookie, 'all')).status).toBe(200);
    expect(await row(b)).toMatchObject({ status: 'rejected', decidedBy: gm.id });
    expect(await eventsOf('gm.blacklisted')).toHaveLength(1);
    expect(await eventsOf('application.rejected')).toHaveLength(2);
  });

  it('two presses at once: both 200, one rejection', async () => {
    const { gm, p, gameId } = await setup();
    const a = await applied(gameId, p);
    const res = await Promise.all([ban(a, gm.cookie, 'all'), ban(a, gm.cookie, 'all')]);
    expect(res.map((r) => r.status)).toEqual([200, 200]);
    expect(await eventsOf('application.rejected')).toHaveLength(1);
  });

  it('a closed application → 409 and no ban; a rejected one without a ban too', async () => {
    const { gm, p, gameId } = await setup();
    const a = await applied(gameId, p);
    await call('delete', `/api/applications/${a}`, p.cookie);
    const r = await ban(a, gm.cookie, 'game');
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('APPLICATION_CLOSED');
    const b = await applied(gameId, await userWithAge(25));
    await call('post', `/api/applications/${b}/reject`, gm.cookie);
    expect((await ban(b, gm.cookie, 'all')).status).toBe(409);
    const c = await applied(gameId, await userWithAge(25));
    await call('post', `/api/applications/${c}/approve`, gm.cookie);
    expect((await ban(c, gm.cookie, 'all')).status).toBe(409);
    expect(await db.select().from(gameBans)).toEqual([]);
    expect(await db.select().from(gmBlacklist)).toEqual([]);
  });

  it("only this game's GM; unknown → 404; bad scope → 400; guest → 401; staff → 403", async () => {
    const { gm, p, gameId } = await setup();
    const a = await applied(gameId, p);
    const otherGm = await userWithAge(30);
    const staff = await userWithAge(30);
    await db.update(users).set({ role: 'admin' }).where(eq(users.id, staff.id));
    for (const cookie of [otherGm.cookie, p.cookie, staff.cookie]) {
      const r = await ban(a, cookie, 'all');
      expect(r.status).toBe(403);
      expect(r.body.error.code).toBe('FORBIDDEN');
    }
    expect((await ban(999_999, gm.cookie, 'game')).status).toBe(404);
    expect((await ban(a, gm.cookie, 'everywhere')).status).toBe(400);
    expect((await ban(a, undefined, 'game')).status).toBe(401);
    expect((await row(a)).status).toBe('pending');
  });

  it('a paused campaign: the applicant can be banned, as he can be rejected', async () => {
    const { gm, p, gameId } = await setup();
    const a = await applied(gameId, p);
    await db.update(games).set({ status: 'paused' }).where(eq(games.id, gameId));
    expect((await ban(a, gm.cookie, 'game')).status).toBe(200);
  });

  it('a deleted applicant → 409, nobody is blocked', async () => {
    const { gm, p, gameId } = await setup();
    const a = await applied(gameId, p);
    await deleteAccount(deps, p.id);
    expect((await ban(a, gm.cookie, 'all')).status).toBe(409);
    expect(await db.select().from(gmBlacklist)).toEqual([]);
  });

  it('ban and approve at once → never both', async () => {
    for (let i = 0; i < 6; i++) {
      await resetDb(db);
      const { gm, p, gameId } = await setup();
      const a = await applied(gameId, p);
      const [b, ok] = await Promise.all([
        ban(a, gm.cookie, i % 2 ? 'all' : 'game'),
        call('post', `/api/applications/${a}/approve`, gm.cookie),
      ]);
      expect([b.status, ok.status].sort()).toEqual([200, 409]);
      expect(await activeOf(p.id)).toHaveLength(ok.status === 200 ? 1 : 0);
      const blocks = [
        ...(await db.select().from(gameBans)),
        ...(await db.select().from(gmBlacklist)),
      ];
      expect(blocks).toHaveLength(b.status === 200 ? 1 : 0);
    }
  }, 60_000);

  it('ban from all games and a new application at once → no pending application is left', async () => {
    for (let i = 0; i < 6; i++) {
      await resetDb(db);
      const { gm, p, gameId } = await setup();
      const second = await createGame(gm.cookie, {}, true);
      const a = await applied(gameId, p);
      const [b, late] = await Promise.all([ban(a, gm.cookie, 'all'), apply(second, p.cookie)]);
      expect(b.status).toBe(200);
      expect([201, 403]).toContain(late.status);
      const left = await db
        .select()
        .from(gameApplications)
        .where(and(eq(gameApplications.userId, p.id), eq(gameApplications.status, 'pending')));
      expect(left).toEqual([]);
    }
  }, 60_000);

  it('two GMs ban applications of each other at once → both succeed', async () => {
    for (let i = 0; i < 4; i++) {
      await resetDb(db);
      const a = await userWithAge(30);
      const b = await userWithAge(30);
      const ga = await createGame(a.cookie, {}, true);
      const gb = await createGame(b.cookie, {}, true);
      const toA = await applied(ga, b);
      const toB = await applied(gb, a);
      const res = await Promise.all([ban(toA, a.cookie, 'all'), ban(toB, b.cookie, 'all')]);
      expect(res.map((r) => r.status)).toEqual([200, 200]);
      expect(await db.select().from(gmBlacklist)).toHaveLength(2);
    }
  }, 60_000);
});

describe('/api/games/:id/bans', () => {
  it('the GM sees banned people and lifts the ban; membership and the application do not return', async () => {
    const { gm, p, gameId } = await setup();
    const m = await userWithAge(25, 'Учасник');
    const ma = await applied(gameId, m);
    await call('post', `/api/applications/${ma}/approve`, gm.cookie);
    await call('post', `/api/games/${gameId}/members/${m.publicId}/ban`, gm.cookie);
    const a = await applied(gameId, p);
    await ban(a, gm.cookie, 'game');
    const list = await call('get', `/api/games/${gameId}/bans`, gm.cookie);
    expect(list.status).toBe(200);
    expect(list.body).toHaveLength(2);
    expect(list.body).toContainEqual({
      publicId: p.publicId,
      nickname: 'Заявник',
      avatarUrl: null,
      createdAt: expect.any(String),
    });
    for (const x of [p, m]) {
      const del = await call('delete', `/api/games/${gameId}/bans/${x.publicId}`, gm.cookie);
      expect(del.status).toBe(204);
    }
    expect((await call('get', `/api/games/${gameId}/bans`, gm.cookie)).body).toEqual([]);
    expect(await eventsOf('member.unbanned')).toHaveLength(2);
    expect(await activeOf(m.id)).toEqual([]);
    expect((await row(a)).status).toBe('rejected');
    await dispatchEvents(deps);
    const told = await db.select().from(notifications).where(eq(notifications.userId, p.id));
    expect(told.map((n) => n.type)).toEqual(['application.rejected']);
    // Звичайний кулдаун після відхилення лишається, далі гра знову приймає заявку.
    expect((await apply(gameId, p.cookie)).body.error.code).toBe('APPLICATION_COOLDOWN');
    await forgetCooldown();
    expect((await apply(gameId, p.cookie)).status).toBe(201);
  });

  it('no such ban → 404; a ban in another game is not touched', async () => {
    const { gm, p, gameId } = await setup();
    const second = await createGame(gm.cookie, {}, true);
    await db.insert(gameBans).values({ gameId: second, userId: p.id });
    for (const who of [p.publicId, 'nobody0000']) {
      const del = await call('delete', `/api/games/${gameId}/bans/${who}`, gm.cookie);
      expect(del.status).toBe(404);
    }
    expect(await db.select().from(gameBans)).toHaveLength(1);
  });

  it('only the GM: the banned, another GM, staff → 403; guest → 401; foreign draft → 404', async () => {
    const { gm, p, gameId } = await setup();
    await db.insert(gameBans).values({ gameId, userId: p.id });
    const other = await userWithAge(30);
    const staff = await userWithAge(30);
    await db.update(users).set({ role: 'owner' }).where(eq(users.id, staff.id));
    const del = `/api/games/${gameId}/bans/${p.publicId}`;
    for (const c of [p.cookie, other.cookie, staff.cookie]) {
      expect((await call('get', `/api/games/${gameId}/bans`, c)).status).toBe(403);
      expect((await call('delete', del, c)).status).toBe(403);
    }
    expect((await call('get', `/api/games/${gameId}/bans`)).status).toBe(401);
    expect((await call('delete', del)).status).toBe(401);
    const draft = await createGame(gm.cookie);
    expect((await call('get', `/api/games/${draft}/bans`, other.cookie)).status).toBe(404);
    expect(await db.select().from(gameBans)).toHaveLength(1);
  });

  it('a deleted person is listed without a name and can be unbanned', async () => {
    const { gm, p, gameId } = await setup();
    await db.insert(gameBans).values({ gameId, userId: p.id });
    await deleteAccount(deps, p.id);
    const list = await call('get', `/api/games/${gameId}/bans`, gm.cookie);
    expect(list.body).toMatchObject([{ publicId: p.publicId, nickname: null, avatarUrl: null }]);
    const del = await call('delete', `/api/games/${gameId}/bans/${p.publicId}`, gm.cookie);
    expect(del.status).toBe(204);
  });
});

describe('/api/me/blacklist — загальний список', () => {
  it('a full list: 409 BLOCKLIST_FULL, nothing changes; repeats and unblocking still work', async () => {
    const { gm, p, gameId } = await setup();
    const a = await applied(gameId, p);
    await db.insert(users).values(
      Array.from({ length: BLOCKLIST_MAX }, (_, i) => ({
        publicId: `f${String(i).padStart(9, '0')}`,
        nickname: `filler${i}`,
        status: 'active' as const,
      })),
    );
    const fillers = await db
      .select({ id: users.id, publicId: users.publicId })
      .from(users)
      .where(like(users.publicId, 'f000%'));
    expect(fillers).toHaveLength(BLOCKLIST_MAX);
    await db
      .insert(gmBlacklist)
      .values(fillers.slice(1).map((f) => ({ gmUserId: gm.id, userId: f.id })));
    const add = (publicId: string) => call('post', `/api/me/blacklist/${publicId}`, gm.cookie);
    // Останнє вільне місце — ще можна.
    expect((await add(fillers[0]!.publicId)).status).toBe(201);
    for (const r of [await add(p.publicId), await ban(a, gm.cookie, 'all')]) {
      expect(r.status).toBe(409);
      expect(r.body.error.code).toBe('BLOCKLIST_FULL');
    }
    expect((await row(a)).status).toBe('pending');
    expect(await db.select().from(gmBlacklist)).toHaveLength(BLOCKLIST_MAX);
    // Повтор — без помилки; бан лише в грі межі не має; чужий список — окремо.
    expect((await add(fillers[0]!.publicId)).status).toBe(201);
    expect((await ban(a, gm.cookie, 'game')).status).toBe(200);
    expect((await call('post', `/api/me/blacklist/${gm.publicId}`, p.cookie)).status).toBe(201);
    await call('delete', `/api/me/blacklist/${fillers[0]!.publicId}`, gm.cookie);
    expect((await add(p.publicId)).status).toBe(201);
  }, 30_000);

  it('a player blocks a GM and staff; nobody is notified, the GM is not limited', async () => {
    const { gm, p, gameId } = await setup();
    const staff = await userWithAge(30);
    await db.update(users).set({ role: 'owner' }).where(eq(users.id, staff.id));
    for (const x of [gm, staff]) {
      expect((await call('post', `/api/me/blacklist/${x.publicId}`, p.cookie)).status).toBe(201);
    }
    expect((await call('get', '/api/me/blacklist', p.cookie)).body).toHaveLength(2);
    await dispatchEvents(deps);
    expect(await db.select().from(notifications)).toEqual([]);
    // Сам гравець може податись до заблокованого ним майстра, а майстер — прийняти його.
    const a = await applied(gameId, p);
    expect((await call('post', `/api/applications/${a}/approve`, gm.cookie)).status).toBe(200);
  });

  it('mutual blocks work; a block does not affect a pending application or membership', async () => {
    const { gm, p, gameId } = await setup();
    const a = await applied(gameId, p);
    expect((await call('post', `/api/me/blacklist/${gm.publicId}`, p.cookie)).status).toBe(201);
    expect((await call('post', `/api/me/blacklist/${p.publicId}`, gm.cookie)).status).toBe(201);
    expect((await row(a)).status).toBe('pending');
    expect((await call('post', `/api/applications/${a}/approve`, gm.cookie)).status).toBe(200);
    expect(await activeOf(p.id)).toHaveLength(1);
  });

  it('a deleted person cannot be blocked but can be unblocked', async () => {
    const { gm, p } = await setup();
    const q = await userWithAge(25);
    await call('post', `/api/me/blacklist/${p.publicId}`, gm.cookie);
    await deleteAccount(deps, p.id);
    await deleteAccount(deps, q.id);
    expect((await call('post', `/api/me/blacklist/${q.publicId}`, gm.cookie)).status).toBe(404);
    const list = await call('get', '/api/me/blacklist', gm.cookie);
    expect(list.body).toMatchObject([{ publicId: p.publicId, nickname: null, avatarUrl: null }]);
    expect((await call('delete', `/api/me/blacklist/${p.publicId}`, gm.cookie)).status).toBe(204);
    expect(await db.select().from(gmBlacklist)).toEqual([]);
  });
});
