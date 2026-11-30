import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { createApp } from '../../src/app.js';
import { resolveLogin } from '../../src/auth/identity.service.js';
import { games, gameTermChanges, users } from '../../src/db/schema/index.js';
import { patchHooks } from '../../src/games/games.service.js';
import { clearDeletedGmContacts } from '../../src/users/game-contacts.js';
import { runDaily } from '../../src/jobs/daily.js';
import { restoreAccount } from '../../src/users/restore.service.js';
import { deleteAccount, eraseAccount, eraseDeletedAccount } from '../../src/users/users.service.js';
import { closeDeps, createUser, resetDb, testDeps } from '../helpers.js';
import { bornYearsAgo, harness } from '../games/fixtures.js';

const deps = await testDeps();
const { db, redis } = deps;
const app = createApp(deps);
const { call, login, createGame } = harness(deps, app);

beforeEach(async () => {
  await redis.flushdb();
  await resetDb(db);
});
afterAll(async () => {
  await redis.flushdb();
  await closeDeps(deps);
});

const LINKS = [{ label: 'Discord', url: 'https://discord.gg/x' }];
const STATUSES = ['draft', 'recruiting', 'started', 'paused', 'finished', 'cancelled'] as const;

/** Майстер з іграми в кожному статусі та стороння гра. */
async function setup() {
  const gm = await createUser(db, { nickname: 'Gm', birthDate: bornYearsAgo(30) });
  const other = await createUser(db, { nickname: 'Other', birthDate: bornYearsAgo(30) });
  const cookie = await login(gm.id);
  const own: number[] = [];
  const contacts = { address: 'вул. Тиха, 1', channelLinks: LINKS };
  for (const status of STATUSES) {
    const id = await createGame(cookie);
    await db
      .update(games)
      .set({ ...contacts, status, city: 'Київ', description: 'Опис' })
      .where(eq(games.id, id));
    own.push(id);
  }
  const foreign = await createGame(await login(other.id));
  await db.update(games).set(contacts).where(eq(games.id, foreign));
  return { gm, own, foreign, cookie };
}

async function expectCleared(own: number[], foreign: number) {
  for (const id of own) {
    const [g] = await db.select().from(games).where(eq(games.id, id));
    expect(g).toMatchObject({ address: null, channelLinks: [], city: 'Київ', description: 'Опис' });
  }
  const [f] = await db.select().from(games).where(eq(games.id, foreign));
  expect(f).toMatchObject({ address: 'вул. Тиха, 1', channelLinks: LINKS });
}

describe('addresses and channel links of a deleted GM', () => {
  it('soft deletion clears them in all own games; restoring does not bring them back', async () => {
    const { gm, own, foreign } = await setup();
    await db.insert(gameTermChanges).values({
      gameId: own[2]!,
      history: {},
      firstChangedAt: new Date(),
      dueAt: new Date(),
    });
    await deleteAccount(deps, gm.id);
    await expectCleared(own, foreign);
    expect(await db.select().from(gameTermChanges)).toEqual([]);
    const [u] = await db.select().from(users).where(eq(users.id, gm.id));
    await restoreAccount(deps, {
      userId: gm.id,
      deletedAt: u!.deletedAt!.getTime(),
      consume: async () => true,
    });
    await expectCleared(own, foreign);
  });

  it('erasing clears them too — a live account and one deleted before the rule', async () => {
    const { gm, own, foreign } = await setup();
    await eraseAccount(deps, gm.id);
    await expectCleared(own, foreign);

    await resetDb(db);
    const old = await setup();
    const deletedAt = new Date();
    deletedAt.setMilliseconds(0);
    await db
      .update(users)
      .set({ status: 'deleted', nickname: null, deletedNickname: 'Gm', deletedAt })
      .where(eq(users.id, old.gm.id));
    await eraseDeletedAccount(deps, {
      userId: old.gm.id,
      deletedAt: deletedAt.getTime(),
      consume: async () => true,
    });
    await expectCleared(old.own, old.foreign);
  });

  it('the daily job clears games of those deleted earlier and leaves the rest', async () => {
    const { gm, own, foreign } = await setup();
    await runDaily(deps);
    expect((await db.select().from(games).where(eq(games.id, own[4]!)))[0]!.address).not.toBeNull();
    await db
      .update(users)
      .set({ status: 'deleted', nickname: null, deletedNickname: 'Gm' })
      .where(eq(users.id, gm.id));
    await runDaily(deps);
    await expectCleared(own, foreign);
  });

  it('an edit that flies during the deletion cannot bring an address back', async () => {
    const { gm, own, cookie } = await setup();
    patchHooks.beforeWrite = async () => {
      patchHooks.beforeWrite = undefined;
      await deleteAccount(deps, gm.id);
    };
    const res = await call('patch', `/api/games/${own[1]}`, cookie, { address: 'вул. Нова, 2' });
    expect(res.status).toBe(409);
    expect((await db.select().from(games).where(eq(games.id, own[1]!)))[0]!.address).toBeNull();
  });

  it('keeps updated_at: for the others the game is not "updated"', async () => {
    const old = new Date('2026-01-01T00:00:00.000Z');
    for (const clear of [
      (id: number) => deleteAccount(deps, id),
      async (id: number) => {
        await db
          .update(users)
          .set({ status: 'deleted', nickname: null, deletedNickname: 'Gm' })
          .where(eq(users.id, id));
        expect(await clearDeletedGmContacts(db)).toBe(STATUSES.length);
      },
    ]) {
      await resetDb(db);
      const { gm, own, foreign } = await setup();
      await db.update(games).set({ updatedAt: old });
      await clear(gm.id);
      await expectCleared(own, foreign);
      const [g] = await db.select().from(games).where(eq(games.id, own[4]!));
      expect(g!.updatedAt).toEqual(old);
    }
  });

  it('a pending registration without games is wiped as before', async () => {
    const { userId } = await resolveLogin(deps, { provider: 'google', subject: 'p' });
    await deleteAccount(deps, userId);
    expect((await db.select().from(users).where(eq(users.id, userId)))[0]!.status).toBe('deleted');
  });
});
