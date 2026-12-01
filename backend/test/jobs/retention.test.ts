import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import {
  DEACTIVATED_KEEP_DAYS,
  ERASE_WARN_DAYS,
  MODERATION_KEEP_DAYS,
  REPORT_KEEP_DAYS,
  TOMBSTONE_KEEP_DAYS,
  UNREAD_NOTIFICATION_KEEP_DAYS,
} from '@nri/shared';
import {
  authIdentities,
  complaints,
  events,
  identityTombstones,
  moderationLog,
  notifications,
  sanctionAppeals,
  sanctions,
  telegramOutbox,
  testerReports,
  users,
} from '../../src/db/schema/index.js';
import {
  eraseDeactivated,
  purgeModeration,
  purgeReports,
  purgeTombstones,
  purgeUnreadNotifications,
  warnDeactivated,
} from '../../src/jobs/retention.js';
import { runDaily } from '../../src/jobs/daily.js';
import {
  claimOutbox,
  enqueueTelegram,
  type OutboxSource,
} from '../../src/notifications/telegram-outbox.js';
import { restoreAccount } from '../../src/users/restore.service.js';
import { deleteAccount } from '../../src/users/users.service.js';
import { closeDeps, createUser, resetDb, testDeps } from '../helpers.js';

const deps = await testDeps();
const { db, redis } = deps;

beforeEach(async () => {
  await redis.flushdb();
  await resetDb(db);
});
afterAll(async () => {
  await redis.flushdb();
  await closeDeps(deps);
});

const DAY = 86_400_000;
const NOW = new Date('2030-03-17T12:00:00Z');
const daysAgo = (n: number) => new Date(NOW.getTime() - n * DAY);
let n = 0;
const person = (patch: Partial<typeof users.$inferInsert> = {}) =>
  createUser(db, { nickname: `Hero${++n}`, birthDate: '1990-01-01', ...patch });

describe('deactivated accounts', () => {
  async function deactivated(days: number, patch: Partial<typeof users.$inferInsert> = {}) {
    const u = await person();
    await db
      .insert(authIdentities)
      .values({ userId: u.id, provider: 'google', subject: `g${u.id}` });
    await deleteAccount(deps, u.id);
    await db
      .update(users)
      .set({ deletedAt: daysAgo(days), ...patch })
      .where(eq(users.id, u.id));
    return u.id;
  }
  const row = async (id: number) => (await db.select().from(users).where(eq(users.id, id)))[0]!;

  it('warned a week before in Telegram, though deactivated; not erased without it', async () => {
    const id = await deactivated(DEACTIVATED_KEEP_DAYS - ERASE_WARN_DAYS);
    const early = await deactivated(DEACTIVATED_KEEP_DAYS - ERASE_WARN_DAYS - 1);
    await db.insert(authIdentities).values({ userId: id, provider: 'telegram', subject: '777' });
    expect(await warnDeactivated(deps, NOW)).toBe(1);
    expect(await warnDeactivated(deps, NOW)).toBe(0);
    const [n] = await db.select().from(notifications).where(eq(notifications.userId, id));
    expect(n).toMatchObject({
      type: 'account.erase_soon',
      payload: { eraseAt: new Date(NOW.getTime() + ERASE_WARN_DAYS * DAY).toISOString() },
    });
    expect(await db.select().from(notifications).where(eq(notifications.userId, early))).toEqual(
      [],
    );
    await db.update(telegramOutbox).set({ createdAt: NOW });
    const items = await claimOutbox(deps, {}, NOW);
    expect(items.map((i) => [i.chatId, i.kind])).toEqual([['777', 'account.erase_soon']]);
    expect(await eraseDeactivated(deps, new Date(NOW.getTime() + 6 * DAY))).toBe(0);
    expect(await eraseDeactivated(deps, new Date(NOW.getTime() + 7 * DAY))).toBe(1);
  });

  it('other messages never go to a deactivated account; restoring drops the warning', async () => {
    const id = await deactivated(DEACTIVATED_KEEP_DAYS);
    await db.insert(authIdentities).values({ userId: id, provider: 'telegram', subject: '778' });
    const [res] = await db
      .insert(notifications)
      .values({ userId: id, type: 'game.started', category: 'games', payload: {} })
      .$returningId();
    const rows = await db.select().from(notifications).where(eq(notifications.id, res!.id));
    expect(await enqueueTelegram(db, rows as OutboxSource[], NOW)).toBe(0);
    await warnDeactivated(deps, NOW);
    await restoreAccount(deps, {
      userId: id,
      deletedAt: (await row(id)).deletedAt!.getTime(),
      consume: () => Promise.resolve(true),
    });
    await db.update(telegramOutbox).set({ createdAt: NOW });
    expect(await claimOutbox(deps, {}, NOW)).toEqual([]);
    expect(
      (await db.select().from(notifications).where(eq(notifications.userId, id))).map(
        (x) => x.type,
      ),
    ).toEqual(['game.started']);
  });

  it('erased after three years, not a day earlier; the rest is left alone', async () => {
    const old = await deactivated(DEACTIVATED_KEEP_DAYS);
    const fresh = await deactivated(DEACTIVATED_KEEP_DAYS - 1);
    const banned = await deactivated(DEACTIVATED_KEEP_DAYS + 9, { isBanned: true });
    const live = await person({ createdAt: daysAgo(9000) });
    await warnDeactivated(deps, daysAgo(ERASE_WARN_DAYS));
    expect(await eraseDeactivated(deps, NOW)).toBe(1);
    expect(await row(old)).toMatchObject({ birthDate: null, deletedNickname: null });
    expect(await db.select().from(authIdentities).where(eq(authIdentities.userId, old))).toEqual(
      [],
    );
    for (const id of [fresh, banned]) expect((await row(id)).birthDate).toBe('1990-01-01');
    expect((await row(live.id)).status).toBe('active');
    expect(await eraseDeactivated(deps, NOW)).toBe(0);
  });

  it('a restored account is not erased; the limit per run holds', async () => {
    const id = await deactivated(DEACTIVATED_KEEP_DAYS + 1);
    await deactivated(DEACTIVATED_KEEP_DAYS + 1);
    await deactivated(DEACTIVATED_KEEP_DAYS + 1);
    await warnDeactivated(deps, daysAgo(ERASE_WARN_DAYS));
    await restoreAccount(deps, {
      userId: id,
      deletedAt: (await row(id)).deletedAt!.getTime(),
      consume: () => Promise.resolve(true),
    });
    expect(await eraseDeactivated(deps, NOW, 1)).toBe(1);
    expect(await eraseDeactivated(deps, NOW)).toBe(1);
    expect((await row(id)).status).toBe('active');
  });
});

it('moderation: finished and old goes; open, active and recent stays', async () => {
  const u = await person();
  const t = await person();
  const old = daysAgo(MODERATION_KEEP_DAYS + 1);
  const recent = daysAgo(MODERATION_KEEP_DAYS - 1);
  const complaint = (status: 'new' | 'actioned', resolvedAt: Date | null) => ({
    reporterId: u.id,
    targetUserId: t.id,
    reason: 'other' as const,
    status,
    resolvedAt,
    createdAt: old,
  });
  await db
    .insert(complaints)
    .values([complaint('new', null), complaint('actioned', old), complaint('actioned', recent)]);
  const sanction = (
    type: 'warning' | 'global_ban',
    startsAt: Date,
    endsAt: Date | null,
    liftedAt: Date | null = null,
  ) => ({ userId: t.id, type, reason: 'r', startsAt, endsAt, liftedAt });
  const ids = await db
    .insert(sanctions)
    .values([
      sanction('global_ban', daysAgo(5000), null), // постійний
      sanction('global_ban', daysAgo(5000), old),
      sanction('global_ban', daysAgo(5000), recent),
      sanction('global_ban', daysAgo(5000), null, old),
      sanction('warning', old, null),
      sanction('warning', recent, null),
    ])
    .$returningId();
  await db.insert(sanctionAppeals).values({ sanctionId: ids[1]!.id, userId: t.id, message: 'm' });
  await db.insert(moderationLog).values([
    { action: 'a', targetType: 'user', targetId: 1, createdAt: old },
    { action: 'b', targetType: 'user', targetId: 1, createdAt: recent },
  ]);
  await db.delete(events);
  await db.insert(events).values([
    { type: 'x', createdAt: old, dispatchedAt: old },
    { type: 'y', createdAt: old },
    { type: 'z', createdAt: recent, dispatchedAt: recent },
  ]);
  await purgeModeration(deps, NOW);
  expect((await db.select().from(complaints)).map((c) => [c.status, c.resolvedAt])).toEqual([
    ['new', null],
    ['actioned', recent],
  ]);
  expect((await db.select().from(sanctions)).map((s) => s.id)).toEqual([
    ids[0]!.id,
    ids[2]!.id,
    ids[5]!.id,
  ]);
  expect(await db.select().from(sanctionAppeals)).toEqual([]);
  expect((await db.select().from(moderationLog)).map((l) => l.action)).toEqual(['b']);
  expect((await db.select().from(events)).map((e) => e.type)).toEqual(['y', 'z']);
});

it('sign-in hashes, unread notifications and reports', async () => {
  const u = await person();
  const stone = (subjectHash: string, isBanned: boolean, days: number) => ({
    provider: 'google' as const,
    subjectHash,
    userId: u.id,
    isBanned,
    createdAt: daysAgo(days),
  });
  await db
    .insert(identityTombstones)
    .values([
      stone('a', false, TOMBSTONE_KEEP_DAYS + 1),
      stone('b', false, TOMBSTONE_KEEP_DAYS - 1),
      stone('c', true, 5000),
    ]);
  expect(await purgeTombstones(deps, NOW)).toBe(1);
  expect((await db.select().from(identityTombstones)).map((s) => s.subjectHash)).toEqual([
    'b',
    'c',
  ]);

  const note = (days: number, readAt: Date | null) => ({
    userId: u.id,
    type: 'game.started',
    category: 'games' as const,
    payload: {},
    link: '/',
    readAt,
    createdAt: daysAgo(days),
  });
  await db
    .insert(notifications)
    .values([
      note(UNREAD_NOTIFICATION_KEEP_DAYS + 1, null),
      note(UNREAD_NOTIFICATION_KEEP_DAYS - 1, null),
      note(UNREAD_NOTIFICATION_KEEP_DAYS + 1, NOW),
    ]);
  expect(await purgeUnreadNotifications(deps, NOW)).toBe(1);
  expect(await db.select().from(notifications)).toHaveLength(2);

  const report = (days: number) => ({
    reporterId: u.id,
    kind: 'bug' as const,
    text: 't',
    pageUrl: '/',
    theme: 'quest-board',
    viewportWidth: 1,
    viewportHeight: 1,
    userAgent: 'x',
    createdAt: daysAgo(days),
  });
  await db.insert(testerReports).values([report(REPORT_KEEP_DAYS + 1), report(1)]);
  expect(await purgeReports(deps, NOW)).toBe(1);
  expect(await db.select().from(testerReports)).toHaveLength(1);
});

it('the daily job runs them', async () => {
  const u = await person();
  await deleteAccount(deps, u.id);
  await db
    .update(users)
    .set({ deletedAt: daysAgo(DEACTIVATED_KEEP_DAYS + 1) })
    .where(eq(users.id, u.id));
  await runDaily(deps, daysAgo(ERASE_WARN_DAYS));
  await runDaily(deps, NOW);
  const [after] = await db.select().from(users).where(eq(users.id, u.id));
  expect(after!.birthDate).toBeNull();
});
