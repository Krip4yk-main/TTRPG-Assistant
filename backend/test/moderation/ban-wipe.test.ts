import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { BAN_WIPE_AFTER_APPEAL_DAYS, BAN_WIPE_DAYS } from '@nri/shared';
import { createApp } from '../../src/app.js';
import { resolveLogin } from '../../src/auth/identity.service.js';
import {
  authIdentities,
  events,
  games,
  identityTombstones,
  moderationLog,
  notificationPrefs,
  notifications,
  sanctionAppeals,
  sanctions,
  telegramOutbox,
  users,
} from '../../src/db/schema/index.js';
import { settleWipeNotices } from '../../src/moderation/ban-wipe.notice.js';
import { changeRole } from '../../src/moderation/roles.service.js';
import {
  claimOutbox,
  markOutboxFailed,
  markOutboxSent,
} from '../../src/notifications/telegram-outbox.js';
import { logger } from '../../src/lib/logger.js';
import { createBanAppeal, decideAppeal } from '../../src/moderation/appeals.service.js';
import {
  banWipeReport,
  runBanWipe,
  sendWipeNotices,
  wipeBannedAccounts,
} from '../../src/moderation/ban-wipe.js';
import { wipePlan, type BanRow } from '../../src/moderation/ban-wipe.rules.js';
import { imposeSanction, liftSanction } from '../../src/moderation/sanctions.service.js';
import { banUser, deleteAccount, eraseAccount } from '../../src/users/users.service.js';
import { closeDeps, createUser, resetDb, testDeps } from '../helpers.js';
import { TEST_NOW } from '../test-now.js';
import { bornYearsAgo, harness } from '../games/fixtures.js';

const deps = await testDeps();
const { db, redis } = deps;
const app = createApp(deps);
const { login, createGame } = harness(deps, app);

const DAY = 86_400_000;
const WIPE = BAN_WIPE_DAYS * DAY;
const now = () => new Date();
const inDays = (n: number, ms = 0) => new Date(Date.now() + n * DAY + ms);
const daysAgo = (n: number) => inDays(-n);

let adminId = 0;
beforeEach(async () => {
  // Час стоїть: межі строків — до мілісекунди.
  vi.useFakeTimers({ toFake: ['Date'], now: TEST_NOW });
  await redis.flushdb();
  await resetDb(db);
  adminId = (await createUser(db, { nickname: 'Admin', role: 'admin' })).id;
});
afterAll(async () => {
  await redis.flushdb();
  await closeDeps(deps);
});

/** Redis, у якому все падає. */
const failingRedis = () =>
  new Proxy(redis, {
    get: () => () => {
      throw new Error('redis down');
    },
  });

const row = async (id: number) => (await db.select().from(users).where(eq(users.id, id)))[0]!;
const sanction = async (id: number) =>
  (await db.select().from(sanctions).where(eq(sanctions.id, id)))[0]!;
const erased = async (id: number) => {
  const u = await row(id);
  return u.status === 'deleted' && u.birthDate === null && u.deletedNickname === null;
};

/** Без Telegram: строк починається з попередження. */
async function person(
  nickname = 'Bad',
  role: 'user' | 'moderator' = 'user',
  provider: 'google' | 'telegram' = 'google',
) {
  const u = await createUser(db, { nickname, role, birthDate: bornYearsAgo(30) });
  await db.insert(authIdentities).values({
    userId: u.id,
    provider,
    subject: `s-${nickname}`,
  });
  return u;
}
const ban = (userId: number, duration = 'permanent') =>
  imposeSanction(deps, adminId, userId, { type: 'global_ban', duration, reason: 'Шахрайство' });

/** Бан «до Плану 38»: давній, без попередження про стирання. */
async function legacyBan(userId: number, startsAt: Date) {
  const s = await ban(userId);
  await db
    .update(sanctions)
    .set({ startsAt, wipeNotifiedAt: null, wipeNoticeId: null, wipeBanEpoch: null })
    .where(eq(sanctions.id, s.id));
  await db.delete(notifications);
  return s.id;
}
/** Бан, чий строк минув. */
async function dueBan(userId: number) {
  const s = await ban(userId);
  await db
    .update(sanctions)
    .set({ startsAt: daysAgo(31), wipeNotifiedAt: daysAgo(31) })
    .where(eq(sanctions.id, s.id));
  return s.id;
}

describe('wipePlan', () => {
  const base: BanRow = {
    startsAt: new Date('2026-01-01T00:00:00Z'),
    endsAt: null,
    wipeNotifiedAt: new Date('2026-01-01T00:00:00Z'),
    appealStatus: null,
    appealDecidedAt: null,
  };
  const at = (role: string, ...bans: Partial<BanRow>[]) => {
    const p = wipePlan(
      role,
      bans.map((b) => ({ ...base, ...b })),
    );
    return p.paused ? 'paused' : (p.at?.toISOString().slice(0, 10) ?? null);
  };

  it('counts 30 days from the start, but not before the notice', () => {
    expect(at('user', {})).toBe('2026-01-31');
    expect(at('user', { wipeNotifiedAt: new Date('2026-03-01T00:00:00Z') })).toBe('2026-03-31');
    expect(at('user', { startsAt: new Date('2026-02-01T00:00:00Z') })).toBe('2026-03-03');
    expect(at('user', { wipeNotifiedAt: null })).toBeNull();
  });

  it('an undecided appeal pauses it, a rejected one leaves at least a week', () => {
    expect(at('user', { appealStatus: 'pending' })).toBe('paused');
    expect(at('user', { appealStatus: 'accepted' })).toBe('paused');
    const rejected = (d: string) =>
      at('user', { appealStatus: 'rejected', appealDecidedAt: new Date(d) });
    expect(rejected('2026-01-10T00:00:00Z')).toBe('2026-01-31');
    expect(rejected('2026-01-30T00:00:00Z')).toBe('2026-02-06');
    expect(rejected('2026-05-01T00:00:00Z')).toBe('2026-05-08');
  });

  it('never for temporary and flag-only bans and for the staff; several bans — the latest', () => {
    expect(at('user')).toBeNull();
    expect(at('user', { endsAt: new Date('2030-01-01T00:00:00Z') })).toBeNull();
    for (const role of ['moderator', 'admin', 'owner']) expect(at(role, {})).toBeNull();
    expect(at('user', {}, { startsAt: new Date('2026-02-01T00:00:00Z') })).toBe('2026-03-03');
    expect(at('user', {}, { wipeNotifiedAt: null })).toBeNull();
    expect(
      at('user', {}, { endsAt: new Date('2030-01-01T00:00:00Z'), appealStatus: 'pending' }),
    ).toBe('paused');
  });
});

describe('the notice', () => {
  it('a new permanent ban tells the date at once; a temporary one does not', async () => {
    const u = await person();
    const s = await ban(u.id);
    const saved = await sanction(s.id);
    expect(saved).toMatchObject({ wipeNotifiedAt: saved.startsAt, wipeBanEpoch: 1 });
    const [n] = await db.select().from(notifications).where(eq(notifications.userId, u.id));
    const wipeAt = new Date(saved.startsAt.getTime() + WIPE).toISOString();
    expect(n!.payload).toMatchObject({ wipeAt });
    expect(n!.payload).not.toHaveProperty('reminder');

    const t = await person('Temp');
    const temp = await ban(t.id, '30d');
    expect(await sanction(temp.id)).toMatchObject({ wipeNotifiedAt: null, wipeBanEpoch: null });
    const [tn] = await db.select().from(notifications).where(eq(notifications.userId, t.id));
    expect(tn!.payload).not.toHaveProperty('wipeAt');
  });

  it('a ban older than 30 days gets a fresh notice period, not an instant wipe', async () => {
    const u = await person();
    const id = await legacyBan(u.id, daysAgo(400));
    await runBanWipe(deps, now());
    expect(await erased(u.id)).toBe(false);
    expect((await sanction(id)).wipeNotifiedAt).toEqual(now());
    const list = await db.select().from(notifications).where(eq(notifications.userId, u.id));
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ type: 'sanction.imposed' });
    expect(list[0]!.payload).toMatchObject({
      reminder: true,
      reason: 'Шахрайство',
      wipeAt: inDays(30).toISOString(),
    });
    // Повтор не попереджає вдруге.
    await runBanWipe(deps, inDays(29, DAY - 1));
    expect(await erased(u.id)).toBe(false);
    expect(await db.select().from(notifications)).toHaveLength(1);
    await runBanWipe(deps, inDays(30));
    expect(await erased(u.id)).toBe(true);
  });

  it('a hidden (soft-deleted) account: no notification, the period still starts', async () => {
    const u = await person();
    await deleteAccount(deps, u.id);
    const s = await ban(u.id);
    expect((await sanction(s.id)).wipeNotifiedAt).toBeNull();
    expect(await sendWipeNotices(deps, inDays(1))).toBe(1);
    expect((await sanction(s.id)).wipeNotifiedAt).toEqual(inDays(1));
    expect(await db.select().from(notifications)).toEqual([]);
    await runBanWipe(deps, inDays(30));
    expect(await erased(u.id)).toBe(false);
    await runBanWipe(deps, inDays(31));
    expect(await erased(u.id)).toBe(true);
  });

  it('no notice for temporary, lifted and erased ones, nor for the staff', async () => {
    const temp = await person('Temp');
    await ban(temp.id, '90d');
    const lifted = await person('Lifted');
    const s = await legacyBan(lifted.id, daysAgo(40));
    await liftSanction(deps, adminId, s);
    const mod = await person('Mod', 'moderator');
    await ban(mod.id);
    const gone = await person('Gone');
    const g = await legacyBan(gone.id, daysAgo(40));
    await eraseAccount(deps, gone.id);
    await db.delete(notifications);
    expect(await sendWipeNotices(deps, now())).toBe(0);
    expect((await sanction(g)).wipeNotifiedAt).toBeNull();
    expect(await db.select().from(notifications)).toEqual([]);
  });
});

describe('the notice in Telegram', () => {
  const outbox = async () => (await db.select().from(telegramOutbox))[0]!;
  const later = (ms: number) => vi.setSystemTime(TEST_NOW + ms);
  async function banned() {
    const u = await person('Tg', 'user', 'telegram');
    const s = await ban(u.id);
    expect(await sanction(s.id)).toMatchObject({ wipeNotifiedAt: null, wipeBanEpoch: 1 });
    return { u, s };
  }

  it('the period starts when it is sent, not when it is queued', async () => {
    const { u, s } = await banned();
    expect((await outbox()).params).toHaveProperty('wipeAt');
    await runBanWipe(deps, inDays(40));
    expect((await sanction(s.id)).wipeNotifiedAt).toBeNull();
    expect(await erased(u.id)).toBe(false);
    later(2 * DAY);
    await markOutboxSent(deps, (await outbox()).id);
    later(0);
    await runBanWipe(deps, inDays(3));
    expect((await sanction(s.id)).wipeNotifiedAt).toEqual(inDays(2));
    expect(await wipeBannedAccounts(deps, inDays(32, -1))).toBe(0);
    expect(await wipeBannedAccounts(deps, inDays(32))).toBe(1);
  });

  it.each([
    ['unreachable', { retryable: false, chatUnreachable: true, error: 'blocked' }],
    ['refused', { retryable: false, error: 'bad request' }],
  ])('%s: the period starts when the delivery failed for good', async (_n, failure) => {
    const { s } = await banned();
    await markOutboxFailed(deps, (await outbox()).id, { ...failure, retryable: true });
    expect(await settleWipeNotices(db, now())).toBe(0);
    later(DAY);
    await markOutboxFailed(deps, (await outbox()).id, failure);
    expect(await settleWipeNotices(db, now())).toBe(1);
    expect((await sanction(s.id)).wipeNotifiedAt).toEqual(new Date(TEST_NOW + DAY));
    expect(await settleWipeNotices(db, inDays(5))).toBe(0);
  });

  it('a vanished queue row starts the period now, not earlier', async () => {
    const { s } = await banned();
    await db.delete(notifications);
    await settleWipeNotices(db, inDays(3));
    expect((await sanction(s.id)).wipeNotifiedAt).toEqual(inDays(3));
  });

  it('is sent despite the muted category and never goes stale; other messages do', async () => {
    const u = await person('Tg', 'user', 'telegram');
    await db.insert(notificationPrefs).values({
      userId: u.id,
      telegram: { moderation: false },
      reminderOffsets: [],
      quietHoursEnabled: false,
    });
    const temp = await ban(u.id, '7d');
    expect(await db.select().from(telegramOutbox)).toEqual([]);
    await liftSanction(deps, adminId, temp.id);
    await ban(u.id);
    expect(await db.select().from(telegramOutbox)).toHaveLength(1);
    const { id } = await outbox();
    const items = await claimOutbox(deps, {}, inDays(3));
    expect(items.map((i) => i.id)).toEqual([id]);

    await db.delete(telegramOutbox);
    const other = await person('Other', 'user', 'telegram');
    await ban(other.id, '7d');
    expect(await claimOutbox(deps, {}, inDays(3))).toEqual([]);
    expect(await outbox()).toMatchObject({ status: 'failed', lastError: 'stale' });
  });

  it('a soft deletion cancels the message: the period starts then', async () => {
    const { u, s } = await banned();
    later(DAY);
    await db.update(users).set({ isBanned: true }).where(eq(users.id, u.id));
    await deleteAccount(deps, u.id);
    await settleWipeNotices(db, now());
    expect((await sanction(s.id)).wipeNotifiedAt!.getTime()).toBeGreaterThanOrEqual(TEST_NOW + DAY);
  });
});

describe('the notice in Telegram: failures and cancellation', () => {
  const HOUR = 3_600_000;
  const outbox = () => db.select().from(telegramOutbox).orderBy(telegramOutbox.id);
  const claim = (at: Date) => claimOutbox(deps, {}, at);
  async function banned() {
    const u = await person('Tg', 'user', 'telegram');
    const s = await ban(u.id);
    const [o] = await outbox();
    return { u, s, o: o! };
  }

  it.each([
    ['5xx', { retryable: true, error: '502: Bad Gateway' }],
    ['our text failed to render', { retryable: false, error: 'render error: TypeError' }],
  ])('%s: retried hourly for a week, then daily with a warning; no period', async (_n, failure) => {
    const { s, o } = await banned();
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    let t = TEST_NOW;
    for (let i = 0; i < 12; i++) {
      expect(await claim(new Date(t))).toHaveLength(1);
      await markOutboxFailed(deps, o.id, failure, new Date(t));
      const [r] = await outbox();
      expect(r!.status).toBe('pending');
      const wait = r!.nextTryAt.getTime() - t;
      expect(wait).toBeLessThanOrEqual(HOUR);
      if (i >= 7) expect(wait).toBe(HOUR);
      t = r!.nextTryAt.getTime();
    }
    expect(warn).not.toHaveBeenCalled();
    const week = inDays(7);
    expect(await claim(week)).toHaveLength(1);
    expect(warn).toHaveBeenCalledTimes(1);
    await markOutboxFailed(deps, o.id, failure, week);
    expect((await outbox())[0]!.nextTryAt).toEqual(inDays(8));
    expect(await settleWipeNotices(db, inDays(60))).toBe(0);
    expect((await sanction(s.id)).wipeNotifiedAt).toBeNull();
    warn.mockRestore();
  });

  it('a bot that crashes without a report: never final, with growing pauses', async () => {
    const { s } = await banned();
    let t = TEST_NOW;
    for (let i = 0; i < 12; i++) {
      expect(await claim(new Date(t))).toHaveLength(1);
      // Доки триває пауза, навіть зі сплилим локом не видається.
      if (i >= 4) expect(await claim(new Date(t + 5 * 60_000))).toEqual([]);
      t += HOUR;
    }
    expect((await outbox())[0]).toMatchObject({ status: 'pending', attempts: 12 });
    await settleWipeNotices(db, inDays(60));
    expect((await sanction(s.id)).wipeNotifiedAt).toBeNull();
  });

  it('unlinked at the claim: the period starts then', async () => {
    const { u, s } = await banned();
    await db.delete(authIdentities).where(eq(authIdentities.userId, u.id));
    vi.setSystemTime(TEST_NOW + DAY);
    expect(await claim(now())).toEqual([]);
    expect((await outbox())[0]).toMatchObject({ status: 'failed', lastError: 'unlinked' });
    await settleWipeNotices(db, inDays(5));
    expect((await sanction(s.id)).wipeNotifiedAt).toEqual(now());
  });

  it('lifting cancels the message; a late "sent" starts nothing', async () => {
    const { u, s, o } = await banned();
    const other = await person('Other', 'user', 'telegram');
    await ban(other.id);
    await liftSanction(deps, adminId, s.id);
    const rows = await outbox();
    const mine = rows.filter((r) => r.userId === u.id);
    expect(mine.map((r) => [r.kind, r.status])).toEqual([
      ['sanction.imposed', 'failed'],
      ['sanction.lifted', 'pending'],
    ]);
    expect(mine[0]!.lastError).toBe('cancelled');
    expect(rows.find((r) => r.userId === other.id)!.status).toBe('pending');
    await markOutboxSent(deps, o.id);
    await runBanWipe(deps, inDays(60));
    expect((await sanction(s.id)).wipeNotifiedAt).toBeNull();
    expect(await erased(u.id)).toBe(false);
  });

  it('the claim re-checks: lifted past the cancellation, another epoch, replaced', async () => {
    for (const [nick, change] of [
      [
        'Lifted',
        (userId: number) =>
          db.update(sanctions).set({ liftedAt: now() }).where(eq(sanctions.userId, userId)),
      ],
      [
        'Epoch',
        (userId: number) => db.update(users).set({ banEpoch: 9 }).where(eq(users.id, userId)),
      ],
      [
        'Replaced',
        (userId: number) =>
          db.update(sanctions).set({ wipeNoticeId: 999 }).where(eq(sanctions.userId, userId)),
      ],
    ] as const) {
      const u = await person(nick, 'user', 'telegram');
      await ban(u.id);
      await change(u.id);
      expect(await claim(now())).toEqual([]);
      const [r] = await db.select().from(telegramOutbox).where(eq(telegramOutbox.userId, u.id));
      expect(r).toMatchObject({ status: 'failed', lastError: 'cancelled' });
    }
  });

  it('a role change while the old message is pending: it is cancelled, the new one counts', async () => {
    const owner = await createUser(db, { nickname: 'Boss', role: 'owner' });
    const { u, s, o } = await banned();
    await db.update(users).set({ role: 'moderator' }).where(eq(users.id, u.id));
    await changeRole(deps, owner.id, u.publicId, { role: 'user' });
    expect((await outbox())[0]).toMatchObject({ id: o.id, status: 'failed' });
    await sendWipeNotices(deps, now());
    const [, fresh] = await outbox();
    expect(fresh).toMatchObject({ status: 'pending' });
    await markOutboxSent(deps, o.id);
    expect(await settleWipeNotices(db, now())).toBe(0);
    vi.setSystemTime(TEST_NOW + DAY);
    await markOutboxSent(deps, fresh!.id);
    await settleWipeNotices(db, now());
    expect((await sanction(s.id)).wipeNotifiedAt).toEqual(new Date(TEST_NOW + DAY));
  });

  it('a chat linked after the notice without one changes nothing', async () => {
    const u = await person();
    const s = await ban(u.id);
    await db
      .insert(authIdentities)
      .values({ userId: u.id, provider: 'telegram', subject: 'late-chat' });
    await runBanWipe(deps, inDays(1));
    expect(await outbox()).toEqual([]);
    expect((await sanction(s.id)).wipeNotifiedAt).toEqual(now());
  });

  it('the date in the message is counted from the claim', async () => {
    const { u, s } = await banned();
    const [item] = await claim(inDays(3));
    expect(item!.params.wipeAt).toBe(inDays(33).toISOString());
    // Після доставки — сталий строк; відмова за апеляцією — не раніше ніж за тиждень.
    await markOutboxSent(deps, item!.id);
    await settleWipeNotices(db, now());
    await db
      .update(sanctions)
      .set({ startsAt: daysAgo(40), wipeNotifiedAt: daysAgo(40) })
      .where(eq(sanctions.id, s.id));
    const a = await createBanAppeal(deps, u.id, 'Прошу');
    await decideAppeal(deps, adminId, a.id, { accept: false });
    const [decided] = await claim(inDays(2));
    expect(decided).toMatchObject({ kind: 'appeal.decided', params: { accepted: false } });
    expect(decided!.params.wipeAt).toBe(inDays(7).toISOString());
  });
});

describe('what resets the notice', () => {
  it('an open appeal postpones it until the rejection', async () => {
    const u = await person();
    const id = await legacyBan(u.id, daysAgo(90));
    const a = await createBanAppeal(deps, u.id, 'Прошу');
    expect(await sendWipeNotices(deps, now())).toBe(0);
    await decideAppeal(deps, adminId, a.id, { accept: false });
    const [decided] = await db.select().from(notifications);
    expect(decided!.payload).not.toHaveProperty('wipeAt');
    expect(await sendWipeNotices(deps, now())).toBe(1);
    expect((await sanction(id)).wipeNotifiedAt).toEqual(now());
  });

  it('another ban epoch: the old notice does not count, a new one is sent', async () => {
    const u = await person();
    const id = await dueBan(u.id);
    await db.update(users).set({ banEpoch: 2 }).where(eq(users.id, u.id));
    expect(await wipeBannedAccounts(deps, now())).toBe(0);
    expect((await banWipeReport(db))[0]).toMatchObject({ state: 'notice_pending' });
    await runBanWipe(deps, now());
    expect(await erased(u.id)).toBe(false);
    expect(await sanction(id)).toMatchObject({ wipeNotifiedAt: now(), wipeBanEpoch: 2 });
    await runBanWipe(deps, inDays(30));
    expect(await erased(u.id)).toBe(true);
  });

  it('changeRole: a banned user is not promoted; demotion starts the period anew', async () => {
    const owner = await createUser(db, { nickname: 'Boss', role: 'owner' });
    const u = await person('Plain', 'user', 'telegram');
    await ban(u.id);
    await expect(
      changeRole(deps, owner.id, u.publicId, { role: 'moderator' }),
    ).rejects.toMatchObject({ code: 'SANCTION_ACTIVE' });
    expect((await row(u.id)).role).toBe('user');

    const mod = await person('Mod', 'moderator', 'telegram');
    await expect(
      imposeSanction(deps, adminId, mod.id, {
        type: 'global_ban',
        duration: 'permanent',
        reason: 'x',
      }),
    ).resolves.toBeTruthy();
    const [s] = await db.select().from(sanctions).where(eq(sanctions.userId, mod.id));
    // Наче попереджений ще звичайним користувачем.
    await db
      .update(sanctions)
      .set({ startsAt: daysAgo(90), wipeNotifiedAt: daysAgo(90), wipeBanEpoch: 1 })
      .where(eq(sanctions.id, s!.id));
    await changeRole(deps, owner.id, mod.publicId, { role: 'user' });
    expect(await sanction(s!.id)).toMatchObject({
      wipeNotifiedAt: null,
      wipeNoticeId: null,
      wipeBanEpoch: null,
    });
    await runBanWipe(deps, now());
    expect(await erased(mod.id)).toBe(false);
  });

  it('the rejection tells the new date — at least a week away', async () => {
    const u = await person();
    const id = await dueBan(u.id);
    const a = await createBanAppeal(deps, u.id, 'Прошу');
    await decideAppeal(deps, adminId, a.id, { accept: false });
    const [n] = await db
      .select()
      .from(notifications)
      .where(eq(notifications.type, 'appeal.decided'));
    expect(n!.payload).toMatchObject({ accepted: false, wipeAt: inDays(7).toISOString() });

    await liftSanction(deps, adminId, id);
    const other = await person('Other');
    await ban(other.id);
    const b = await createBanAppeal(deps, other.id, 'Прошу');
    await decideAppeal(deps, adminId, b.id, { accept: true });
    const [m] = await db
      .select()
      .from(notifications)
      .where(eq(notifications.entityId, b.sanctionId));
    expect(JSON.stringify(m!.payload)).toContain('wipeAt');
    const decided = await db
      .select()
      .from(notifications)
      .where(and(eq(notifications.userId, other.id), eq(notifications.type, 'appeal.decided')));
    expect(decided[0]!.payload).not.toHaveProperty('wipeAt');
  });
});

describe('the wipe', () => {
  it('exactly 30 days after the ban: data erased, tombstones banned, logged by the system', async () => {
    const u = await person();
    await ban(u.id);
    expect(await wipeBannedAccounts(deps, inDays(30, -1))).toBe(0);
    expect(await erased(u.id)).toBe(false);
    expect(await wipeBannedAccounts(deps, inDays(30))).toBe(1);
    expect(await erased(u.id)).toBe(true);
    expect(await row(u.id)).toMatchObject({ isBanned: true, nickname: null });
    expect(await db.select().from(authIdentities)).toEqual([]);
    const [t] = await db.select().from(identityTombstones);
    expect(t).toMatchObject({ isBanned: true, userId: u.id });
    await expect(
      resolveLogin(deps, { provider: 'google', subject: 's-Bad' }),
    ).rejects.toMatchObject({ code: 'IDENTITY_BANNED' });
    const [log] = await db
      .select()
      .from(moderationLog)
      .where(eq(moderationLog.action, 'account.ban_wipe'));
    expect(log).toMatchObject({ actorId: null, targetType: 'user', targetId: u.id });
    const [ev] = await db.select().from(events).where(eq(events.type, 'user.deleted'));
    expect(ev!.payload).toEqual({ erased: true, reason: 'ban_wipe' });
    // Санкція (історія модерації) лишається.
    expect(await db.select().from(sanctions)).toHaveLength(1);
    // Повтор нічого не робить.
    expect(await wipeBannedAccounts(deps, inDays(60))).toBe(0);
    expect(
      await db.select().from(moderationLog).where(eq(moderationLog.action, 'account.ban_wipe')),
    ).toHaveLength(1);
  });

  it('a later unban of the wiped account lifts the tombstones', async () => {
    const u = await person();
    const s = await dueBan(u.id);
    await wipeBannedAccounts(deps, now());
    await liftSanction(deps, adminId, s);
    const again = await resolveLogin(deps, { provider: 'google', subject: 's-Bad' });
    expect(again.isNew).toBe(true);
    expect(again.userId).not.toBe(u.id);
  });

  it('a temporary ban, a lifted ban and a ban by the flag alone are never wiped', async () => {
    const temp = await person('Temp');
    await ban(temp.id, '90d');
    const lifted = await person('Lifted');
    await liftSanction(deps, adminId, await dueBan(lifted.id));
    const flag = await person('Flag');
    await banUser(deps, flag.id);
    await runBanWipe(deps, inDays(80));
    for (const u of [temp, lifted, flag]) expect(await erased(u.id)).toBe(false);
  });

  it('a lifted and a new ban: the days count from the new one', async () => {
    const u = await person();
    await liftSanction(deps, adminId, await dueBan(u.id));
    await ban(u.id);
    expect(await wipeBannedAccounts(deps, inDays(29))).toBe(0);
    expect(await wipeBannedAccounts(deps, inDays(30))).toBe(1);
  });

  it('an inconsistent row (active sanction, but not banned) is not touched', async () => {
    const u = await person();
    await dueBan(u.id);
    await db.update(users).set({ isBanned: false }).where(eq(users.id, u.id));
    expect(await wipeBannedAccounts(deps, now())).toBe(0);
    expect(await erased(u.id)).toBe(false);
  });

  it('the staff is never wiped', async () => {
    const m = await person('Mod', 'moderator');
    const s = await dueBan(m.id);
    expect(await wipeBannedAccounts(deps, now())).toBe(0);
    // Роль зняли: спершу попередження, тоді строк.
    await db.update(users).set({ role: 'user' }).where(eq(users.id, m.id));
    await db.update(sanctions).set({ wipeNotifiedAt: null }).where(eq(sanctions.id, s));
    await runBanWipe(deps, now());
    expect(await erased(m.id)).toBe(false);
  });

  it('an open appeal blocks it; a late rejection leaves a week; an acceptance cancels', async () => {
    const u = await person();
    await dueBan(u.id);
    const { id } = await createBanAppeal(deps, u.id, 'Прошу');
    expect(await wipeBannedAccounts(deps, inDays(100))).toBe(0);
    await decideAppeal(deps, adminId, id, { accept: false });
    expect(await wipeBannedAccounts(deps, inDays(BAN_WIPE_AFTER_APPEAL_DAYS, -1))).toBe(0);
    expect(await wipeBannedAccounts(deps, inDays(BAN_WIPE_AFTER_APPEAL_DAYS))).toBe(1);

    const other = await person('Other');
    await dueBan(other.id);
    const a = await createBanAppeal(deps, other.id, 'Прошу');
    await decideAppeal(deps, adminId, a.id, { accept: true });
    expect(await wipeBannedAccounts(deps, inDays(100))).toBe(0);
    expect(await erased(other.id)).toBe(false);
  });

  it('re-checks under the lock: an appeal or an unban committed meanwhile wins', async () => {
    for (const [nick, change] of [
      [
        'Appeal',
        async (userId: number, sanctionId: number, tx: typeof db) => {
          await tx.insert(sanctionAppeals).values({ sanctionId, userId, message: 'Прошу' });
        },
      ],
      [
        'Unban',
        async (userId: number, _s: number, tx: typeof db) => {
          await tx.update(users).set({ isBanned: false }).where(eq(users.id, userId));
        },
      ],
    ] as const) {
      const u = await person(nick);
      const s = await dueBan(u.id);
      let wiping: Promise<number>;
      await db.transaction(async (tx) => {
        await tx.select().from(users).where(eq(users.id, u.id)).for('update');
        wiping = wipeBannedAccounts(deps, now());
        await new Promise((r) => setTimeout(r, 200));
        await change(u.id, s, tx as unknown as typeof db);
      });
      expect(await wiping!).toBe(0);
      expect(await erased(u.id)).toBe(false);
    }
  });

  it('a failure after the commit: counted, logged, not repeated', async () => {
    const u = await person();
    await dueBan(u.id);
    const log = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    const broken = { ...deps, redis: failingRedis() };
    expect(await wipeBannedAccounts(broken, now())).toBe(1);
    expect(log.mock.calls.map((c) => c[1])).toContain(
      'ban wipe: erased, but after-commit effects failed',
    );
    log.mockRestore();
    expect(await erased(u.id)).toBe(true);
    expect(await wipeBannedAccounts(deps, now())).toBe(0);
  });

  it('goes in small batches', async () => {
    const people = [];
    for (const n of ['A1', 'A2', 'A3']) {
      const u = await person(n);
      await dueBan(u.id);
      people.push(u.id);
    }
    expect(await wipeBannedAccounts(deps, now(), 2)).toBe(2);
    expect(await Promise.all(people.map(erased))).toEqual([true, true, false]);
    expect(await wipeBannedAccounts(deps, now(), 2)).toBe(1);
  });

  it('wipes contacts of the games and does not repeat the cascade', async () => {
    const gm = await person('Gm');
    const g = await createGame(await login(gm.id), { address: 'вул. Тиха, 1' }, true);
    await dueBan(gm.id);
    expect((await db.select().from(games).where(eq(games.id, g)))[0]!.status).toBe('cancelled');
    await wipeBannedAccounts(deps, now());
    expect((await db.select().from(games).where(eq(games.id, g)))[0]!.address).toBeNull();
    const cancelled = await db.select().from(events).where(eq(events.type, 'game.cancelled'));
    expect(cancelled).toHaveLength(1);
  });
});

describe('report', () => {
  it('lists ids, dates and states, changes nothing', async () => {
    const due = await person('Due');
    await dueBan(due.id);
    const waiting = await person('Waiting');
    await ban(waiting.id);
    const old = await person('Old');
    await legacyBan(old.id, daysAgo(90));
    const appealed = await person('Appealed');
    await dueBan(appealed.id);
    await createBanAppeal(deps, appealed.id, 'Прошу');
    const mod = await person('Mod', 'moderator');
    await ban(mod.id);
    const flag = await person('Flag');
    await banUser(deps, flag.id);
    const temp = await person('Temp');
    await ban(temp.id, '7d');
    const rows = await banWipeReport(db);
    expect(Object.fromEntries(rows.map((r) => [r.userId, r.state]))).toEqual({
      [due.id]: 'due',
      [waiting.id]: 'waiting',
      [old.id]: 'notice_pending',
      [appealed.id]: 'appeal_open',
      [mod.id]: 'staff',
      [flag.id]: 'flag_only',
    });
    expect(Object.keys(rows[0]!).sort()).toEqual([
      'startsAt',
      'state',
      'userId',
      'wipeAt',
      'wipeNotifiedAt',
    ]);
    expect(await erased(due.id)).toBe(false);
  });
});
