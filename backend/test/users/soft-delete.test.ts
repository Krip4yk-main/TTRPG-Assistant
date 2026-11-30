import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import request from 'supertest';
import { createApp, type AppDeps } from '../../src/app.js';
import { linkIdentity, resolveLogin } from '../../src/auth/identity.service.js';
import { createSession } from '../../src/auth/session.service.js';
import { issueCalendarFeed, renderCalendarFeed } from '../../src/calendar/calendar-feed.service.js';
import {
  authIdentities,
  availabilityBusyDates,
  availabilityBusySlots,
  availabilitySlots,
  calendarFeeds,
  calendarImportBusy,
  calendarImports,
  calendarPinnedGames,
  events,
  gameMembers,
  games,
  hiddenProfileGames,
  identityTombstones,
  notificationPrefs,
  notifications,
  sessions,
  telegramOutbox,
  userProfiles,
  users,
} from '../../src/db/schema/index.js';
import { findDemo } from '../../src/cli/demo/reset.js';
import {
  createNotification,
  insertEventNotifications,
} from '../../src/notifications/notifications.service.js';
import { claimOutbox, enqueueTelegram } from '../../src/notifications/telegram-outbox.js';
import { encryptUrl, importKey } from '../../src/scheduling/ical/crypto.js';
import { parseIcsBusy } from '../../src/scheduling/ical/ics-parse.js';
import { runCalendarImportSync } from '../../src/scheduling/ical/calendar-import.service.js';
import { recomputeAvatar } from '../../src/users/avatar.js';
import {
  changeNickname,
  completeProfile,
  deleteAccount,
  eraseAccount,
} from '../../src/users/users.service.js';
import { closeDeps, createUser, DEADLOCK, failingDb, resetDb, testDeps } from '../helpers.js';
import { harness } from '../games/fixtures.js';

const base = await testDeps();
let onFetch: () => Promise<void> = async () => {};
let fetches = 0;
const deps: AppDeps = {
  ...base,
  icsFetcher: async () => {
    fetches++;
    await onFetch();
    return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'END:VCALENDAR'].join('\r\n');
  },
  icsParser: async (input) => parseIcsBusy(input),
};
const { db, redis } = deps;
const app = createApp(deps);
const { call, login, createGame, userWithAge } = harness(deps, app);

beforeEach(async () => {
  await redis.flushdb();
  await resetDb(db);
  onFetch = async () => {};
  fetches = 0;
});
afterAll(async () => {
  await redis.flushdb();
  await closeDeps(deps);
});

const TG = { provider: 'telegram' as const, subject: '777', displayName: 'T' };
const userRow = async (id: number) => (await db.select().from(users).where(eq(users.id, id)))[0]!;

/** Активний користувач з усім, що має пережити видалення. */
async function hero(nickname = 'Hero') {
  const u = await createUser(db, {
    nickname,
    birthDate: '1990-05-05',
    avatarUrl: 'https://img.example.com/a.png',
    avatarSource: 'custom',
    customAvatarUrl: 'https://img.example.com/a.png',
    myLimits: ['без розчленування'],
  });
  await db.insert(authIdentities).values({
    userId: u.id,
    ...TG,
    avatarUrl: 'https://img.example.com/tg.png',
  });
  await db.insert(userProfiles).values({ userId: u.id, bio: 'secret bio', city: 'Київ' });
  await db.insert(availabilitySlots).values({ userId: u.id, weekday: 1, startMin: 0, endMin: 60 });
  await db.insert(availabilityBusyDates).values({ userId: u.id, date: '2030-01-01' });
  await db
    .insert(availabilityBusySlots)
    .values({ userId: u.id, weekday: 2, startMin: 0, endMin: 60 });
  await db.insert(notificationPrefs).values({
    userId: u.id,
    telegram: {},
    reminderOffsets: [60],
  } as typeof notificationPrefs.$inferInsert);
  return u;
}

async function importOf(userId: number) {
  await db.insert(calendarImports).values({
    userId,
    urlEnc: encryptUrl(importKey(deps.env), userId, 'https://calendar.example.com/x/basic.ics'),
    host: 'calendar.example.com',
    lastSyncAt: new Date(Date.now() - 86_400_000),
    lastAttemptAt: new Date(Date.now() - 86_400_000),
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  await db.insert(calendarImportBusy).values({
    userId,
    startsAt: new Date(Date.now() + 86_400_000),
    endsAt: new Date(Date.now() + 90_000_000),
  });
}

const notify = (userId: number) => ({
  userId,
  type: 'session.reminder' as const,
  category: 'reminders' as const,
  params: { gameId: 1, gameTitle: 'Гра', sessionId: 5, startsAt: new Date().toISOString() },
  entityType: 'session',
  entityId: 5,
});

describe('POST /api/me/delete (and the old DELETE /api/me) — soft deletion', () => {
  it('POST /api/me/delete never erases: pending is refused, the owner too, CSRF required', async () => {
    const { userId } = await resolveLogin(deps, { provider: 'google', subject: 'p' });
    expect((await call('post', '/api/me/delete', await login(userId))).status).toBe(403);
    expect((await userRow(userId)).status).toBe('pending');
    const owner = await createUser(db, { nickname: 'Boss', role: 'owner' });
    const res = await call('post', '/api/me/delete', await login(owner.id));
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('OWNER_CANNOT_DELETE');
    const u = await createUser(db, { nickname: 'Plain' });
    const cookie = await login(u.id);
    expect((await request(app).post('/api/me/delete').set('Cookie', cookie)).status).toBe(403);
    expect((await userRow(u.id)).status).toBe('active');
  });

  it.each([
    ['post', '/api/me/delete'],
    ['delete', '/api/me'],
  ] as const)(
    '%s %s hides the profile, keeps the data and the identities',
    async (method, path) => {
      const u = await hero();
      await importOf(u.id);
      const gm = await userWithAge(30, 'Gm');
      const g = await createGame(gm.cookie);
      await db.insert(calendarPinnedGames).values({ userId: u.id, gameId: g });
      await db.insert(hiddenProfileGames).values({ userId: u.id, gameId: g });
      const cookie = await login(u.id);
      const res = await call(method, path, cookie);
      expect(res.status).toBe(204);

      const row = await userRow(u.id);
      expect(row).toMatchObject({
        status: 'deleted',
        role: 'user',
        nickname: null,
        deletedNickname: 'Hero',
        avatarUrl: null,
        avatarSource: 'custom',
        customAvatarUrl: 'https://img.example.com/a.png',
        birthDate: '1990-05-05',
        myLimits: ['без розчленування'],
      });
      expect(row.deletedAt).not.toBeNull();
      for (const t of [
        authIdentities,
        userProfiles,
        availabilitySlots,
        availabilityBusyDates,
        availabilityBusySlots,
        calendarImports,
        calendarImportBusy,
        hiddenProfileGames,
        notificationPrefs,
      ] as const) {
        expect(await db.select().from(t).where(eq(t.userId, u.id))).toHaveLength(1);
      }
      // Закріплення гри зникає разом із членством.
      expect(await db.select().from(calendarPinnedGames)).toEqual([]);
      // Ідентичність і так зайнята — надгробків немає; сесій теж.
      expect(await db.select().from(identityTombstones)).toEqual([]);
      expect(await db.select().from(sessions).where(eq(sessions.userId, u.id))).toEqual([]);
      expect((await call('get', '/api/me', cookie)).status).toBe(401);
      const ev = await db.select().from(events).where(eq(events.type, 'user.deleted'));
      expect(ev).toHaveLength(1);
    },
  );

  it('login is refused: no session, no new account; the identity cannot be linked elsewhere', async () => {
    const u = await hero();
    await deleteAccount(deps, u.id);
    expect(await resolveLogin(deps, TG)).toEqual({ userId: u.id, isNew: false });
    await expect(createSession(deps, u.id, {})).rejects.toMatchObject({ status: 401 });
    expect(await db.select().from(sessions)).toEqual([]);
    const other = await createUser(db, { nickname: 'Other' });
    await expect(linkIdentity(deps, other.id, TG)).rejects.toMatchObject({
      code: 'IDENTITY_TAKEN',
    });
    expect(await db.select().from(users)).toHaveLength(2);
  });

  it('a login that raced with the deletion leaves no session behind', async () => {
    const u = await hero();
    let created: Promise<unknown>;
    await db.transaction(async (tx) => {
      await tx.update(users).set({ status: 'deleted' }).where(eq(users.id, u.id));
      created = createSession(deps, u.id, {}).catch((e: unknown) => e);
      await new Promise((r) => setTimeout(r, 200));
    });
    expect(await created!).toMatchObject({ status: 401 });
    expect(await db.select().from(sessions)).toEqual([]);
  });

  it('leaves unfinished games and cancels own ones, exactly as before', async () => {
    const u = await hero();
    const cookie = await login(u.id);
    const own = await createGame(cookie);
    const gm = await userWithAge(30, 'Gm');
    const theirs = await createGame(gm.cookie, {}, true);
    await db.insert(gameMembers).values({ gameId: theirs, userId: u.id });
    await deleteAccount(deps, u.id);
    expect((await db.select().from(games).where(eq(games.id, own)))[0]!.status).toBe('cancelled');
    const [m] = await db.select().from(gameMembers).where(eq(gameMembers.userId, u.id));
    expect(m).toMatchObject({ leftReason: 'account_deleted' });
    expect(m!.leftAt).not.toBeNull();
  });

  it('a moderator loses the role; the owner cannot delete; a second deletion is refused', async () => {
    const m = await createUser(db, { nickname: 'Mod', role: 'moderator' });
    await deleteAccount(deps, m.id);
    expect(await userRow(m.id)).toMatchObject({ role: 'user', deletedNickname: 'Mod' });
    await expect(deleteAccount(deps, m.id)).rejects.toMatchObject({ status: 401 });
    expect(await userRow(m.id)).toMatchObject({ deletedNickname: 'Mod' });
    const owner = await createUser(db, { nickname: 'Boss', role: 'owner' });
    await expect(deleteAccount(deps, owner.id)).rejects.toMatchObject({
      code: 'OWNER_CANNOT_DELETE',
    });
    await expect(eraseAccount(deps, owner.id)).rejects.toMatchObject({
      code: 'OWNER_CANNOT_DELETE',
    });
  });

  it('a pending registration is wiped entirely, as before', async () => {
    const { userId } = await resolveLogin(deps, TG);
    await deleteAccount(deps, userId);
    expect(await db.select().from(authIdentities)).toEqual([]);
    expect(await db.select().from(identityTombstones)).toHaveLength(1);
    expect((await resolveLogin(deps, TG)).isNew).toBe(true);
  });

  it('a ban imposed on the hidden account keeps its identities out', async () => {
    const u = await hero();
    await deleteAccount(deps, u.id);
    await db.update(users).set({ isBanned: true }).where(eq(users.id, u.id));
    expect((await resolveLogin(deps, TG)).userId).toBe(u.id);
    const other = await createUser(db, { nickname: 'Other' });
    await expect(linkIdentity(deps, other.id, TG)).rejects.toMatchObject({
      code: 'IDENTITY_TAKEN',
    });
  });
});

describe('reserved nickname', () => {
  it('rename, profile completion and dev-login cannot take it (case-insensitive)', async () => {
    const u = await hero('Saruman');
    await deleteAccount(deps, u.id);
    const other = await createUser(db, { nickname: 'Other' });
    const res = await call('patch', '/api/me/nickname', await login(other.id), {
      nickname: 'saruman',
    });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('NICKNAME_TAKEN');
    expect((await userRow(other.id)).nickname).toBe('Other');

    const { userId: pending } = await resolveLogin(deps, { ...TG, subject: '778' });
    await expect(
      completeProfile(deps, pending, { nickname: 'SARUMAN', birthDate: '1990-01-01' }),
    ).rejects.toMatchObject({ code: 'NICKNAME_TAKEN' });
    expect(await userRow(pending)).toMatchObject({ status: 'pending', nickname: null });
  });

  it('dev-login under a reserved nickname → 409, nothing is created', async () => {
    const u = await hero('Saruman');
    await deleteAccount(deps, u.id);
    const d = await testDeps({ NODE_ENV: 'development', DEV_LOGIN_ENABLED: 'true' });
    d.redis.disconnect();
    const devApp = createApp({ ...d, db, redis });
    const res = await harness(deps, devApp).call('post', '/api/auth/dev-login', undefined, {
      nickname: 'Saruman',
    });
    expect(res.status).toBe(409);
    expect(await db.select().from(users)).toHaveLength(1);
    expect(await db.select().from(authIdentities)).toHaveLength(1);
  });

  it('race: the nickname is taken while the deletion is committing → 409 (rename, completion)', async () => {
    const other = await createUser(db, { nickname: 'Other' });
    const { userId: pending } = await resolveLogin(deps, { ...TG, subject: '778' });
    const takers: [string, (nick: string) => Promise<unknown>][] = [
      ['First', (nick) => changeNickname(deps, other.id, nick)],
      [
        'Second',
        (nick) => completeProfile(deps, pending, { nickname: nick, birthDate: '1990-01-01' }),
      ],
    ];
    for (const [nick, take] of takers) {
      const u = await createUser(db, { nickname: nick });
      let result: Promise<unknown>;
      await db.transaction(async (tx) => {
        await tx
          .update(users)
          .set({ status: 'deleted', nickname: null, deletedNickname: nick })
          .where(eq(users.id, u.id));
        result = take(nick).catch((e: unknown) => e);
        await new Promise((r) => setTimeout(r, 300));
      });
      expect(await result!).toMatchObject({ code: 'NICKNAME_TAKEN' });
    }
    expect((await userRow(other.id)).nickname).toBe('Other');
    expect(await userRow(pending)).toMatchObject({ status: 'pending', nickname: null });
  });

  it('race with the real deletion: the nickname always stays with the deleted account', async () => {
    for (let i = 0; i < 5; i++) {
      await resetDb(db);
      const u = await hero('Saruman');
      const other = await createUser(db, { nickname: 'Other' });
      const [del, ren] = await Promise.allSettled([
        deleteAccount(deps, u.id),
        changeNickname(deps, other.id, 'Saruman'),
      ]);
      expect(del.status).toBe('fulfilled');
      expect(ren.status).toBe('rejected');
      expect((ren as PromiseRejectedResult).reason).toMatchObject({ code: 'NICKNAME_TAKEN' });
      expect((await userRow(u.id)).deletedNickname).toBe('Saruman');
      expect((await userRow(other.id)).nickname).toBe('Other');
    }
  }, 30_000);

  it('a reserved nickname given away by an old pod does not block its new holder from deleting', async () => {
    const a = await hero('Saruman');
    await deleteAccount(deps, a.id);
    const b = await createUser(db, { nickname: 'saruman', birthDate: '1990-01-01' });
    await deleteAccount(deps, b.id);
    expect(await userRow(b.id)).toMatchObject({
      status: 'deleted',
      nickname: null,
      deletedNickname: null,
      birthDate: '1990-01-01',
    });
    expect((await userRow(a.id)).deletedNickname).toBe('Saruman');
  });

  it('erasing frees the nickname', async () => {
    const u = await hero('Saruman');
    await eraseAccount(deps, u.id);
    expect(await userRow(u.id)).toMatchObject({ nickname: null, deletedNickname: null });
    const other = await createUser(db, { nickname: 'Other' });
    expect((await changeNickname(deps, other.id, 'Saruman')).nickname).toBe('Saruman');
  });

  it('demo reset still recognises a soft-deleted legacy demo account', async () => {
    const u = await createUser(db, { nickname: 'demo_x' });
    await db.insert(authIdentities).values({
      userId: u.id,
      provider: 'dev',
      subject: 'demo_x',
      displayName: (await import('../../src/cli/demo/reset.js')).DEMO_IDENTITY_MARKER,
    });
    await db.insert(events).values({
      type: (await import('../../src/cli/demo/reset.js')).DEMO_MANIFEST_EVENT as 'user.deleted',
      payload: {},
    });
    await deleteAccount(deps, u.id);
    expect((await findDemo(db)).userIds).toEqual([u.id]);
  });
});

describe('nothing reaches a deleted account', () => {
  it('createNotification / event notifications / Telegram queue skip it (nothing bursts out later)', async () => {
    const u = await hero();
    const other = await createUser(db, { nickname: 'Other' });
    await deleteAccount(deps, u.id);
    expect(await db.transaction((tx) => createNotification(deps, tx, notify(u.id)))).toBeNull();
    const [ev] = await db.insert(events).values({ type: 'game.started' }).$returningId();
    const rows = await db.transaction((tx) =>
      insertEventNotifications(deps, tx, [
        { ...notify(u.id), eventId: ev!.id },
        { ...notify(other.id), eventId: ev!.id },
      ]),
    );
    expect(rows.map((r) => r.userId)).toEqual([other.id]);
    const n = rows[0]!;
    expect(await enqueueTelegram(db, [{ ...n, userId: u.id }])).toBe(0);
    expect(await db.select().from(telegramOutbox)).toEqual([]);
    expect(
      await db.select().from(notifications).where(eq(notifications.userId, u.id)),
    ).toHaveLength(0);
  });

  it('a notification racing with the deletion is not left behind', async () => {
    const u = await hero();
    let created: Promise<unknown>;
    await db.transaction(async (tx) => {
      await tx.update(users).set({ status: 'deleted' }).where(eq(users.id, u.id));
      created = db.transaction((t) => createNotification(deps, t, notify(u.id)));
      await new Promise((r) => setTimeout(r, 200));
    });
    expect(await created!).toBeNull();
    expect(await db.select().from(notifications)).toEqual([]);
  });

  it('a pending Telegram row of a deleted account is never handed to the bot', async () => {
    const u = await hero();
    await db.transaction((tx) => createNotification(deps, tx, notify(u.id)));
    await db.update(users).set({ status: 'deleted' }).where(eq(users.id, u.id));
    expect(await claimOutbox(deps, {})).toEqual([]);
    const [row] = await db.select().from(telegramOutbox);
    expect(row).toMatchObject({ status: 'failed', lastError: 'unlinked' });
  });

  it('the ICS link dies and is not re-created by a late request', async () => {
    const u = await hero();
    const { url } = await issueCalendarFeed(deps, u.id);
    const file = url.split('/').pop()!;
    expect(await renderCalendarFeed(deps, file)).not.toBeNull();
    await deleteAccount(deps, u.id);
    expect(await db.select().from(calendarFeeds)).toEqual([]);
    expect((await call('get', `/api/cal/${file}`)).status).toBe(404);
    await expect(issueCalendarFeed(deps, u.id)).rejects.toMatchObject({ status: 401 });
    expect(await db.select().from(calendarFeeds)).toEqual([]);
  });

  it('background calendar import: not fetched; a sync in flight is discarded', async () => {
    const u = await hero();
    await importOf(u.id);
    const { id: other } = await createUser(db, { nickname: 'Other' });
    await importOf(other);
    await deleteAccount(deps, u.id);
    await runCalendarImportSync(deps, new Date());
    expect(fetches).toBe(1);

    const [before] = await db
      .select()
      .from(calendarImports)
      .where(eq(calendarImports.userId, other));
    await db
      .update(calendarImports)
      .set({ lastAttemptAt: new Date(Date.now() - 86_400_000) })
      .where(eq(calendarImports.userId, other));
    await db.insert(calendarImportBusy).values({
      userId: other,
      startsAt: new Date(Date.now() + 86_400_000),
      endsAt: new Date(Date.now() + 90_000_000),
    });
    onFetch = () => deleteAccount(deps, other);
    await runCalendarImportSync(deps, new Date(Date.now() + 1000));
    expect(fetches).toBe(2);
    // Порожній календар не замінив збереженої зайнятості.
    expect(
      await db.select().from(calendarImportBusy).where(eq(calendarImportBusy.userId, other)),
    ).toHaveLength(1);
    const [after] = await db
      .select()
      .from(calendarImports)
      .where(eq(calendarImports.userId, other));
    expect(after!.lastSyncAt).toEqual(before!.lastSyncAt);
  });
});

describe('what others see', () => {
  it('public profile, OG and the cached sitemap show nothing of it', async () => {
    const u = await hero();
    expect((await call('get', '/sitemap.xml')).text).toContain(u.publicId);
    await deleteAccount(deps, u.id);
    const p = await call('get', `/api/users/${u.publicId}`);
    expect(p.body).toMatchObject({ publicId: u.publicId, status: 'deleted' });
    expect(JSON.stringify(p.body)).not.toMatch(/Hero|secret bio|Київ|img\.example/);
    const og = await call('get', `/api/og/users/${u.publicId}`);
    expect(og.text).not.toMatch(/Hero|secret bio|img\.example/);
    expect((await call('get', '/sitemap.xml')).text).not.toContain(u.publicId);
  });

  it('the avatar does not come back with a late recalculation (login, linking)', async () => {
    const u = await hero();
    await deleteAccount(deps, u.id);
    await recomputeAvatar(db, u.id);
    await resolveLogin(deps, { ...TG, avatarUrl: 'https://img.example.com/new.png' });
    expect((await userRow(u.id)).avatarUrl).toBeNull();
  });

  it('a recalculation racing with the deletion does not write the avatar back', async () => {
    const u = await hero();
    await db
      .update(users)
      .set({ avatarSource: 'telegram', avatarUrl: null })
      .where(eq(users.id, u.id));
    let recalculated: Promise<unknown>;
    await db.transaction(async (tx) => {
      await tx.update(users).set({ status: 'deleted' }).where(eq(users.id, u.id));
      recalculated = recomputeAvatar(db, u.id);
      await new Promise((r) => setTimeout(r, 200));
    });
    await recalculated!;
    expect((await userRow(u.id)).avatarUrl).toBeNull();
  });

  it('the GM sees an anonymous applicant: no age fit, no avatar, no nickname', async () => {
    const gm = await userWithAge(30, 'Gm');
    const g = await createGame(gm.cookie, { ageRating: '18+' }, true);
    const p = await userWithAge(25, 'Applicant');
    const a = await call('post', `/api/games/${g}/applications`, p.cookie, {
      warningsAccepted: true,
      answers: [],
    });
    expect(a.status).toBe(201);
    const before = await call('get', `/api/games/${g}/applications`, gm.cookie);
    expect(before.body[0].meetsAgeRating).toBe(true);
    await deleteAccount(deps, p.id);
    const after = await call('get', `/api/games/${g}/applications`, gm.cookie);
    expect(after.body[0]).toMatchObject({
      status: 'withdrawn',
      meetsAgeRating: false,
      applicant: { publicId: p.publicId, nickname: null, avatarUrl: null },
    });
  });

  it('common times: the calendar of a deleted member of a finished game is not used', async () => {
    const gm = await userWithAge(30, 'Gm');
    const g = await createGame(gm.cookie, {}, true);
    const u = await hero();
    await importOf(u.id);
    await db.insert(gameMembers).values({ gameId: g, userId: u.id });
    await db.update(games).set({ status: 'finished' }).where(eq(games.id, g));
    const names = async () =>
      (await call('get', `/api/games/${g}/common-times`, gm.cookie)).body.participants.map(
        (x: { nickname: string | null }) => x.nickname,
      );
    expect(await names()).toEqual(['Gm', 'Hero']);
    await deleteAccount(deps, u.id);
    expect(await names()).toEqual(['Gm']);
  });

  it('staff search and card: no nickname match, no login methods', async () => {
    const admin = await createUser(db, { nickname: 'Admin', role: 'admin' });
    const cookie = await login(admin.id);
    const u = await hero();
    await deleteAccount(deps, u.id);
    const byNick = await call('get', '/api/admin/users?q=Hero', cookie);
    expect(byNick.body.items).toEqual([]);
    const byId = await call('get', `/api/admin/users?q=${u.publicId}`, cookie);
    expect(byId.body.items[0]).toMatchObject({
      nickname: null,
      avatarUrl: null,
      status: 'deleted',
      hasTelegram: false,
    });
    const card = await call('get', `/api/admin/users/${u.publicId}`, cookie);
    expect(card.body).toMatchObject({ nickname: null, hasTelegram: false });
    expect(JSON.stringify(card.body)).not.toMatch(/Hero/);
  });

  it('erasing removes what soft deletion keeps', async () => {
    const u = await hero();
    await issueCalendarFeed(deps, u.id);
    await eraseAccount(deps, u.id);
    for (const t of [
      authIdentities,
      userProfiles,
      availabilitySlots,
      availabilityBusyDates,
      availabilityBusySlots,
      calendarFeeds,
    ] as const) {
      expect(await db.select().from(t).where(eq(t.userId, u.id))).toHaveLength(0);
    }
    expect(
      await db
        .select()
        .from(identityTombstones)
        .where(and(eq(identityTombstones.userId, u.id))),
    ).toHaveLength(1);
  });
});

describe('nickname deadlock', () => {
  it('is retried; when it persists — 409, not 500', async () => {
    const u = await createUser(db, { nickname: 'Old' });
    const once = { ...deps, db: failingDb(db, DEADLOCK, 1) };
    expect((await changeNickname(once, u.id, 'New')).nickname).toBe('New');
    const always = { ...deps, db: failingDb(db, DEADLOCK, 99) };
    await expect(changeNickname(always, u.id, 'Newer')).rejects.toMatchObject({
      status: 409,
      code: 'NICKNAME_TAKEN',
    });
    const { userId } = await resolveLogin(deps, { provider: 'google', subject: 'p' });
    const input = { nickname: 'Fresh', birthDate: '1990-01-01' };
    await expect(
      completeProfile({ ...deps, db: failingDb(db, DEADLOCK, 99) }, userId, input),
    ).rejects.toMatchObject({ status: 409, code: 'NICKNAME_TAKEN' });
    const retried = { ...deps, db: failingDb(db, DEADLOCK, 1) };
    expect(await completeProfile(retried, userId, input)).toEqual({ ok: true });
  });
});
