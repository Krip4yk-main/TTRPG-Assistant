import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { createApp } from '../../src/app.js';
import { MIGRATIONS_DIR } from '../../src/db/checksums.js';
import {
  applicationConstraintResponses,
  gameApplications,
  users,
} from '../../src/db/schema/index.js';
import { banUser, deleteAccount, eraseAccount } from '../../src/users/users.service.js';
import { harness } from '../games/fixtures.js';
import { closeDeps, createUser, resetDb, testDeps } from '../helpers.js';

const deps = await testDeps();
const { db, redis } = deps;
const app = createApp(deps);
const { call, createGame, userWithAge } = harness(deps, app);

beforeEach(async () => {
  await redis.flushdb();
  await resetDb(db);
});
afterAll(async () => {
  await redis.flushdb();
  await closeDeps(deps);
});

const UPDATED = new Date('2026-01-02T03:04:05.678Z');
const STATUSES = ['pending', 'approved', 'rejected', 'withdrawn', 'cancelled', 'expired'] as const;

/** Заявка з межею, повідомленням і відповіддю майстра, що цитує межу. */
async function applied(
  gameId: number,
  userId: number,
  status: (typeof STATUSES)[number] = 'approved',
) {
  const [a] = await db
    .insert(gameApplications)
    .values({
      gameId,
      userId,
      status,
      message: 'Привіт',
      answers: ['так'],
      constraints: [{ id: 'c1', text: 'Без павуків' }],
      warningsAcceptedAt: new Date(),
      updatedAt: UPDATED,
    })
    .$returningId();
  await db.insert(applicationConstraintResponses).values({
    applicationId: a!.id,
    constraintId: 'c1',
    response: 'partial',
    comment: 'Про павуків — лише згадки',
  });
  return a!.id;
}
const application = async (id: number) =>
  (await db.select().from(gameApplications).where(eq(gameApplications.id, id)))[0]!;
const responses = async (id: number) =>
  db
    .select()
    .from(applicationConstraintResponses)
    .where(eq(applicationConstraintResponses.applicationId, id));
const expectGone = async (id: number) => {
  expect((await application(id)).constraints).toEqual([]);
  expect(await responses(id)).toEqual([]);
};
const expectKept = async (id: number) => {
  expect((await application(id)).constraints).toEqual([{ id: 'c1', text: 'Без павуків' }]);
  expect(await responses(id)).toHaveLength(1);
};

async function scene() {
  const gm = await userWithAge(30);
  const gameId = await createGame(gm.cookie, {}, true);
  const player = await createUser(db, { birthDate: '1990-05-05', nickname: 'Player' });
  return { gm, gameId, player };
}

describe('«Стерти назавжди» — межі в заявках', () => {
  it('заявки всіх статусів; повідомлення й відповіді лишаються; чужі не зачіпаються', async () => {
    const { gameId, player } = await scene();
    const other = await createUser(db);
    const ids: number[] = [];
    for (const s of STATUSES) ids.push(await applied(gameId, player.id, s));
    const foreign = await applied(gameId, other.id);
    await eraseAccount(deps, player.id);
    for (const id of ids) await expectGone(id);
    expect(await application(ids[1]!)).toMatchObject({
      status: 'approved',
      message: 'Привіт',
      answers: ['так'],
      updatedAt: UPDATED,
    });
    await expectKept(foreign);
  });

  it('звичайне видалення їх зберігає; стирання після нього — прибирає', async () => {
    const { gameId, player } = await scene();
    const id = await applied(gameId, player.id);
    await deleteAccount(deps, player.id);
    await expectKept(id);
    await db.update(users).set({ status: 'active' }).where(eq(users.id, player.id));
    await expectKept(id);
    await eraseAccount(deps, player.id);
    await expectGone(id);
  });

  it('бан сам меж не прибирає', async () => {
    const { gameId, player } = await scene();
    const id = await applied(gameId, player.id, 'rejected');
    await banUser(deps, player.id);
    await expectKept(id);
  });

  it('межі в чужих заявках на ігри майстра, якого стирають, лишаються', async () => {
    const { gm, gameId, player } = await scene();
    const id = await applied(gameId, player.id);
    await eraseAccount(deps, gm.id);
    await expectKept(id);
  });

  it('відповідь майстра після стирання — 404, рядка немає', async () => {
    const { gm, gameId, player } = await scene();
    const id = await applied(gameId, player.id);
    await eraseAccount(deps, player.id);
    const res = await call('put', `/api/applications/${id}/constraints/c1`, gm.cookie, {
      response: 'accepted',
    });
    expect(res.status).toBe(404);
    await expectGone(id);
  });

  it('відповідь і стирання одночасно — після обох нічого не лишається', async () => {
    const { gm, gameId, player } = await scene();
    const id = await applied(gameId, player.id);
    const [res] = await Promise.all([
      call('put', `/api/applications/${id}/constraints/c1`, gm.cookie, { response: 'accepted' }),
      eraseAccount(deps, player.id),
    ]);
    expect([200, 404]).toContain(res.status);
    await expectGone(id);
  });
});

describe('міграція 0068', () => {
  const run = async () => {
    const file = readFileSync(join(MIGRATIONS_DIR, '0068_plan39_erase_limits.sql'), 'utf8');
    for (const s of file.split('--> statement-breakpoint')) await db.execute(sql.raw(s));
  };

  it('лише вже стерті; видалені з поверненням і активні — ні; повтор нічого не міняє', async () => {
    const { gameId, player } = await scene();
    const erased = await createUser(db, { status: 'deleted', nickname: null, birthDate: null });
    const byDate = await createUser(db, {
      status: 'deleted',
      nickname: null,
      birthDate: '1990-05-05',
    });
    const byNick = await createUser(db, {
      status: 'deleted',
      nickname: null,
      birthDate: null,
      deletedNickname: 'Був',
    });
    const gone = await applied(gameId, erased.id);
    const kept = [];
    for (const u of [player, byDate, byNick]) kept.push(await applied(gameId, u.id));
    await run();
    await run();
    await expectGone(gone);
    expect((await application(gone)).updatedAt).toEqual(UPDATED);
    for (const id of kept) await expectKept(id);
  });
});
