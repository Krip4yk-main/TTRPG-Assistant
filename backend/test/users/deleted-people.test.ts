import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, inArray, sql } from 'drizzle-orm';
import type { NotificationParams } from '@nri/shared';
import { createApp, type AppDeps } from '../../src/app.js';
import { linkIdentity } from '../../src/auth/identity.service.js';
import { createSession } from '../../src/auth/session.service.js';
import {
  replaceAvailability,
  updateCalendarSettings,
} from '../../src/availability/availability.service.js';
import { issueCalendarFeed } from '../../src/calendar/calendar-feed.service.js';
import { pinGame } from '../../src/calendar/game-busy.service.js';
import {
  authIdentities,
  availabilitySlots,
  calendarFeeds,
  calendarImports,
  calendarPinnedGames,
  entityViews,
  events,
  gmBlacklist,
  hiddenProfileGames,
  notes,
  notificationPrefs,
  notifications,
  sessions,
  telegramOutbox,
  textAlerts,
  userProfiles,
  userSettings,
  users,
} from '../../src/db/schema/index.js';
import { logger } from '../../src/lib/logger.js';
import { addToBlacklist } from '../../src/members/members.service.js';
import { putGamePrivateNote } from '../../src/notes/notes.service.js';
import {
  listNotifications,
  markRead,
  putPrefs,
} from '../../src/notifications/notifications.service.js';
import { findStoredPerson, lastStoredIds } from '../../src/notifications/people.js';
import { claimOutbox } from '../../src/notifications/telegram-outbox.js';
import { setProfileGameHidden, updateProfile } from '../../src/profiles/profiles.service.js';
import { putCalendarImport } from '../../src/scheduling/ical/calendar-import.service.js';
import { parseIcsBusy } from '../../src/scheduling/ical/ics-parse.js';
import { restoreAccount } from '../../src/users/restore.service.js';
import {
  changeAvatar,
  changeDefaultView,
  changeMyLimits,
  changeNickname,
  changeUiPrefs,
  deleteAccount,
  eraseAccount,
  eraseDeletedAccount,
  unlinkIdentity,
} from '../../src/users/users.service.js';
import { markViewedByUser } from '../../src/views/views.service.js';
import { changeTour } from '../../src/tour/tour.service.js';
import { closeDeps, createUser, DEADLOCK, resetDb, testDeps } from '../helpers.js';
import { harness } from '../games/fixtures.js';

const base = await testDeps();
const deps: AppDeps = {
  ...base,
  icsFetcher: async () => ['BEGIN:VCALENDAR', 'VERSION:2.0', 'END:VCALENDAR'].join('\r\n'),
  icsParser: async (input) => parseIcsBusy(input),
};
const { db, redis } = deps;
const app = createApp(deps);
const { createGame, userWithAge, login } = harness(deps, app);

beforeEach(async () => {
  await redis.flushdb();
  await resetDb(db);
});
afterAll(async () => {
  await redis.flushdb();
  await closeDeps(deps);
});

const userRow = async (id: number) => (await db.select().from(users).where(eq(users.id, id)))[0]!;
const accessTo = async (userId: number) => ({
  userId,
  deletedAt: (await userRow(userId)).deletedAt!.getTime(),
  consume: async () => true,
});
const hero = (nickname = 'Г"ерой\\') => createUser(db, { nickname, birthDate: '1990-05-05' });

/** Чужі сповіщення (і рядки Telegram-черги), що називають `who` та `other`. */
async function mentions(viewer: number, who: typeof users.$inferSelect, other: typeof who) {
  const ref = (u: typeof who) => ({ publicId: u.publicId, nickname: u.nickname });
  const list: [string, NotificationParams][] = [
    ['application.created', { gameTitle: 'Гра', gameId: 1, actor: ref(who) }],
    ['rating.member_left', { gameTitle: 'Гра', ratee: ref(who) }],
    [
      'session.rsvp_declined',
      { actor: ref(who), absentees: [ref(who), ref(other)], count: 1, sessionId: 4 },
    ],
    [
      'member.left',
      { actor: ref(other), reason: `{"nickname": "x", "publicId": "${who.publicId}"}` },
    ],
  ];
  for (const [type, payload] of list) {
    const [n] = await db
      .insert(notifications)
      .values({ userId: viewer, type, category: 'members', payload })
      .$returningId();
    await db.insert(telegramOutbox).values({
      notificationId: n!.id,
      userId: viewer,
      chatId: '42',
      kind: type,
      params: payload,
    });
  }
  return list.map(([, p]) => p);
}

const stored = async () => ({
  notifications: (await db.select().from(notifications).orderBy(notifications.id)).map(
    (n) => n.payload,
  ),
  outbox: (await db.select().from(telegramOutbox).orderBy(telegramOutbox.id)).map((n) => n.params),
});

describe('stored copies of a deleted person in notifications', () => {
  async function setup() {
    const who = await hero();
    const other = await createUser(db, { nickname: 'Other' });
    const viewer = await createUser(db, { nickname: 'Viewer' });
    await db
      .insert(authIdentities)
      .values({ userId: viewer.id, provider: 'telegram', subject: '42' });
    const original = await mentions(viewer.id, who, other);
    const masked = [
      { gameTitle: 'Гра', gameId: 1, actor: null },
      { gameTitle: 'Гра' },
      {
        actor: null,
        absentees: [{ publicId: other.publicId, nickname: 'Other' }],
        count: 1,
        sessionId: 4,
      },
      original[3],
    ];
    const listed = async () =>
      (await listNotifications(deps, viewer.id, {})).items.map((n) => n.params).reverse();
    return { who, viewer, original, masked, listed };
  }

  it('soft deletion hides them in every reader, storage is untouched, restore brings them back', async () => {
    const { who, viewer, original, masked, listed } = await setup();
    expect(await listed()).toEqual(original);
    await deleteAccount(deps, who.id);
    expect(await listed()).toEqual(masked);
    const [first] = await db.select().from(notifications).orderBy(notifications.id);
    expect((await markRead(deps, viewer.id, first!.id)).params).toEqual(masked[0]);
    expect((await claimOutbox(deps, { limit: 10 })).map((i) => i.params)).toEqual(masked);
    expect((await stored()).notifications).toEqual(original);
    expect((await stored()).outbox).toEqual(original);
    await restoreAccount(deps, await accessTo(who.id));
    expect(await listed()).toEqual(original);
  });

  for (const via of ['active', 'soft-deleted'] as const) {
    it(`erasing (${via}) scrubs the stored copies and leaves the rest`, async () => {
      const { who, masked, original, listed } = await setup();
      await db
        .update(telegramOutbox)
        .set({ status: 'sent' })
        .where(inArray(telegramOutbox.kind, ['application.created']));
      if (via === 'active') await eraseAccount(deps, who.id);
      else {
        await deleteAccount(deps, who.id);
        await eraseDeletedAccount(deps, await accessTo(who.id));
      }
      const left = await stored();
      for (const list of [left.notifications, left.outbox]) {
        expect(list[0]).toEqual(masked[0]);
        expect(list[1]).toEqual({ gameTitle: 'Гра', ratee: null });
        expect(list[2]).toMatchObject({ actor: null, absentees: [null, { nickname: 'Other' }] });
        // Текст, що лише схожий на збережену людину, не змінюється.
        expect(list[3]).toEqual(original[3]);
        expect(JSON.stringify(list)).not.toContain('ерой');
      }
      expect(await listed()).toEqual(masked);
    });
  }

  /** Стирання, під час якого (до блокування рядка) `during` встигає щось записати. */
  async function eraseWhile(d: AppDeps, userId: number, during: () => Promise<unknown>) {
    let erased: Promise<unknown>;
    await db.transaction(async (tx) => {
      await tx.select().from(users).where(eq(users.id, userId)).for('update');
      erased = eraseAccount(d, userId);
      erased.catch(() => {});
      // Перший пошук уже відбувся, стирання чекає на рядок.
      await new Promise((r) => setTimeout(r, 400));
      await during();
    });
    await erased!;
  }

  it('a notification created between the search and the lock is scrubbed after the commit', async () => {
    const { who, viewer, original } = await setup();
    const other = await createUser(db, { nickname: 'Other2' });
    await eraseWhile(deps, who.id, () => mentions(viewer.id, who, other));
    const left = await stored();
    for (const list of [left.notifications, left.outbox]) {
      expect(list).toHaveLength(8);
      expect(list[4]).toEqual({ gameTitle: 'Гра', gameId: 1, actor: null });
      expect(list[7]).toMatchObject({ reason: original[3]!.reason });
      expect(JSON.stringify(list)).not.toContain('ерой');
    }
  });

  /** БД, у якій `times` перших `update` поза транзакцією падає з `err`. */
  function failingUpdates(err: unknown, times: number) {
    const state = { left: times };
    const failing = new Proxy(db, {
      get(target, prop) {
        if (prop === 'update' && state.left > 0) {
          return () => {
            state.left--;
            throw err;
          };
        }
        const v = Reflect.get(target, prop) as unknown;
        return typeof v === 'function' ? (v as (...a: never[]) => unknown).bind(target) : v;
      },
    });
    return { state, failing };
  }

  it('a deadlock in the scrub after the commit is retried', async () => {
    const { who, viewer } = await setup();
    const other = await createUser(db, { nickname: 'Other2' });
    const { state, failing } = failingUpdates(DEADLOCK, 1);
    await eraseWhile({ ...deps, db: failing }, who.id, () => mentions(viewer.id, who, other));
    expect(state.left).toBe(0);
    expect(JSON.stringify(await stored())).not.toContain('ерой');
  });

  it('a failure of the scrub after the commit is logged, the account stays erased', async () => {
    const { who, viewer } = await setup();
    const other = await createUser(db, { nickname: 'Other2' });
    const { failing } = failingUpdates(new Error('boom'), 99);
    const log = vi.spyOn(logger, 'error').mockImplementation(() => {});
    try {
      await eraseWhile({ ...deps, db: failing }, who.id, () => mentions(viewer.id, who, other));
      expect(log).toHaveBeenCalledWith(
        expect.objectContaining({ userId: who.id }),
        expect.stringContaining('scrub'),
      );
    } finally {
      log.mockRestore();
    }
    expect(await userRow(who.id)).toMatchObject({ status: 'deleted', birthDate: null });
  });

  it('the search can be limited to rows after the first pass', async () => {
    const { who } = await setup();
    const all = await findStoredPerson(db, who.publicId);
    expect(all.notifications.length).toBeGreaterThan(1);
    const [n, o] = [all.notifications[0]!, all.outbox[1]!];
    const later = await findStoredPerson(db, who.publicId, { notifications: n, outbox: o });
    expect(later.notifications).toEqual(all.notifications.filter((id) => id > n));
    expect(later.outbox).toEqual(all.outbox.filter((id) => id > o));
    // Межа — найбільший id таблиці, а не знайденого (останній рядок цієї людини не називає).
    const ids = async (t: typeof notifications | typeof telegramOutbox) =>
      (await db.select({ id: t.id }).from(t)).map((r) => r.id);
    expect(await lastStoredIds(db)).toEqual({
      notifications: Math.max(...(await ids(notifications))),
      outbox: Math.max(...(await ids(telegramOutbox))),
    });
  });

  it('a page costs one extra query, and none when nobody is named', async () => {
    const { viewer } = await setup();
    let selects = 0;
    const counting = new Proxy(db, {
      get(target, prop) {
        if (prop === 'select') selects++;
        const v = Reflect.get(target, prop) as unknown;
        return typeof v === 'function' ? (v as (...a: never[]) => unknown).bind(target) : v;
      },
    });
    await listNotifications({ ...deps, db: counting }, viewer.id, {});
    expect(selects).toBe(2);
    await db.update(notifications).set({ payload: { gameTitle: 'Гра' } });
    selects = 0;
    await listNotifications({ ...deps, db: counting }, viewer.id, {});
    expect(selects).toBe(1);
  });

  /** Текстові й JSON-стовпці всієї БД, де є `needle`. */
  async function columnsWith(needle: string): Promise<string[]> {
    const [tables] = (await db.execute(sql`
      SELECT c.table_name AS t, c.column_name AS c FROM information_schema.columns c
      JOIN information_schema.tables x USING (table_schema, table_name)
      WHERE c.table_schema = DATABASE() AND x.table_type = 'BASE TABLE'
        AND c.data_type IN ('varchar', 'char', 'text', 'mediumtext', 'longtext', 'json')`)) as unknown as [
      { t: string; c: string }[],
    ];
    const hits: string[] = [];
    for (const { t, c } of tables) {
      const [rows] = (await db.execute(
        sql.raw(`SELECT 1 FROM \`${t}\` WHERE \`${c}\` LIKE '%${needle}%' LIMIT 1`),
      )) as unknown as [unknown[]];
      if (rows.length) hits.push(`${t}.${c}`);
    }
    return hits;
  }

  it('erasing leaves neither the current nor a former nickname in any column of the database', async () => {
    const who = await hero('Zzunique');
    const other = await createUser(db, { nickname: 'Other' });
    const viewer = await createUser(db, { nickname: 'Viewer' });
    const cookie = await login(who.id);
    const g = await createGame(cookie, {}, true);
    const p = await userWithAge(30, 'Player');
    await db.insert(gmBlacklist).values({ gmUserId: p.id, userId: who.id });
    await addToBlacklist(deps, who.id, p.publicId);
    // Сповіщення, створені до й після перейменування.
    await mentions(viewer.id, who, other);
    await db.insert(textAlerts).values({
      userId: who.id,
      source: 'nickname',
      entityId: who.id,
      field: 'nickname',
      text: 'Zzunique',
      textHash: 'x',
      reasons: [{ category: 'russian', match: 'Zzunique' }],
    });
    await changeNickname(deps, who.id, 'Zzunique2');
    await mentions(viewer.id, await userRow(who.id), other);
    await markViewedByUser(deps, who.id, { entityType: 'game', ids: [g] });
    // Перевірка не порожня: до стирання нік справді лежить у кількох місцях.
    expect(await columnsWith('Zzunique')).toEqual(
      expect.arrayContaining([
        'users.nickname',
        'notifications.payload',
        'telegram_outbox.params',
        'text_alerts.text',
        'text_alerts.reasons',
      ]),
    );
    await eraseAccount(deps, who.id);
    expect(await columnsWith('Zzunique')).toEqual([]);
    expect(await db.select().from(events)).not.toEqual([]);
  });
});

describe('requests in flight during the deletion write nothing', () => {
  type Ctx = { id: number; gameId: number; otherPublicId: string };
  const count = async (t: { userId: unknown }, id: number) =>
    (
      (await db.execute(
        sql`SELECT COUNT(*) AS n FROM ${t as never} WHERE user_id = ${id}`,
      )) as unknown as [{ n: number }[]]
    )[0][0]!.n;
  const writers: [
    string,
    (c: Ctx) => Promise<unknown>,
    ((c: Ctx) => Promise<unknown>)?,
    number?,
  ][] = [
    [
      'profile',
      (c) => updateProfile(deps, c.id, { bio: 'late', city: undefined }),
      (c) => count(userProfiles, c.id),
    ],
    [
      'hidden game',
      (c) => setProfileGameHidden(deps, c.id, c.gameId, true),
      (c) => count(hiddenProfileGames, c.id),
    ],
    [
      'availability',
      (c) =>
        replaceAvailability(deps, c.id, {
          slots: [{ weekday: 1, startMin: 0, endMin: 60 }],
          busyDates: [],
        }),
      (c) => count(availabilitySlots, c.id),
    ],
    [
      'calendar settings',
      (c) => updateCalendarSettings(deps, c.id, { calendarAutoBusy: false }),
      (c) => count(userSettings, c.id),
    ],
    [
      'calendar import',
      (c) => putCalendarImport(deps, c.id, { url: 'https://calendar.example.com/x/basic.ics' }),
      (c) => count(calendarImports, c.id),
    ],
    ['pinned game', (c) => pinGame(deps, c.id, c.gameId), (c) => count(calendarPinnedGames, c.id)],
    [
      'notification prefs',
      (c) =>
        putPrefs(deps, c.id, {
          telegram: {
            applications: true,
            members: true,
            sessions: true,
            reminders: true,
            games: true,
            ratings: true,
            moderation: true,
          },
          reminderOffsets: [60],
        }),
      (c) => count(notificationPrefs, c.id),
    ],
    [
      'private note',
      (c) => putGamePrivateNote(deps, c.id, c.gameId, { body: 'late', version: 0 }),
      (c) => count(notes, c.id),
    ],
    [
      'views',
      (c) => markViewedByUser(deps, c.id, { entityType: 'game', ids: [c.gameId] }),
      (c) => count(entityViews, c.id),
    ],
    [
      'blacklist',
      (c) => addToBlacklist(deps, c.id, c.otherPublicId),
      async (c) =>
        (await db.select().from(gmBlacklist).where(eq(gmBlacklist.gmUserId, c.id))).length,
    ],
    [
      'limits',
      (c) => changeMyLimits(deps, c.id, ['late']),
      async (c) => (await userRow(c.id)).myLimits.length,
    ],
    [
      'avatar',
      (c) => changeAvatar(deps, c.id, { source: 'none' }),
      async (c) => ((await userRow(c.id)).avatarSource === 'auto' ? 0 : 1),
    ],
    [
      'ui prefs',
      (c) => changeUiPrefs(deps, c.id, { tearAnimation: false }),
      async (c) => ((await userRow(c.id)).qbTearAnimation ? 0 : 1),
    ],
    [
      'default view',
      (c) => changeDefaultView(deps, c.id, 'gm'),
      async (c) => ((await userRow(c.id)).defaultView === 'player' ? 0 : 1),
    ],
    [
      'tour',
      (c) => changeTour(deps, c.id, { type: 'reset' }),
      async (c) => ((await userRow(c.id)).tour === null ? 0 : 1),
    ],
    [
      'unlink',
      (c) => unlinkIdentity(deps, c.id, 'google'),
      async (c) =>
        2 - (await db.select().from(authIdentities).where(eq(authIdentities.userId, c.id))).length,
    ],
    [
      'link',
      (c) => linkIdentity(deps, c.id, { provider: 'telegram', subject: 'late' }),
      async (c) =>
        (await db.select().from(authIdentities).where(eq(authIdentities.userId, c.id))).length - 2,
      404,
    ],
    ['calendar feed', (c) => issueCalendarFeed(deps, c.id), (c) => count(calendarFeeds, c.id)],
    [
      'session',
      (c) => createSession(deps, c.id, { userAgent: 'late' }),
      async () => (await db.select().from(sessions).where(eq(sessions.userAgent, 'late'))).length,
    ],
  ];

  it.each(writers)('%s', async (_name, write, leftovers, status = 401) => {
    const gm = await userWithAge(30, 'Gm');
    const gameId = await createGame(gm.cookie, {}, true);
    const other = await createUser(db, { nickname: 'Other' });
    await db.insert(authIdentities).values([
      { userId: gm.id, provider: 'google', subject: 'g' },
      { userId: gm.id, provider: 'discord', subject: 'd' },
    ]);
    await db.delete(entityViews);
    const ctx = { id: gm.id, gameId, otherPublicId: other.publicId };
    let result: Promise<unknown>;
    await db.transaction(async (tx) => {
      await tx.update(users).set({ status: 'deleted' }).where(eq(users.id, gm.id));
      result = write(ctx).catch((e: unknown) => e);
      await new Promise((r) => setTimeout(r, 250));
    });
    const r = await result!;
    if (_name !== 'views') expect(r).toMatchObject({ status });
    expect(await leftovers!(ctx)).toBe(0);
  });
});

describe('restore vs a rename to the reserved nickname', () => {
  it('the nickname always goes back to its owner', async () => {
    for (let i = 0; i < 8; i++) {
      await resetDb(db);
      const u = await hero('Saruman');
      const other = await createUser(db, { nickname: 'Other' });
      await deleteAccount(deps, u.id);
      const access = await accessTo(u.id);
      const restore = () => restoreAccount(deps, access);
      const rename = () => changeNickname(deps, other.id, 'saruman');
      const [a, b] = i % 2 ? [restore, rename] : [rename, restore];
      const results = await Promise.allSettled([a(), b()]);
      const [restored, renamed] = i % 2 ? results : [results[1], results[0]];
      expect(restored!.status).toBe('fulfilled');
      expect(renamed!.status).toBe('rejected');
      expect((renamed as PromiseRejectedResult).reason).toMatchObject({
        status: 409,
        code: 'NICKNAME_TAKEN',
      });
      expect((await userRow(other.id)).nickname).toBe('Other');
      expect((await userRow(u.id)).nickname).toBe('Saruman');
    }
  }, 30_000);

  it('a rename that holds the nickname uncommitted: the restore waits, the rename is refused', async () => {
    const u = await hero('Saruman');
    const other = await createUser(db, { nickname: 'Other' });
    await deleteAccount(deps, u.id);
    const access = await accessTo(u.id);
    let restored: Promise<unknown>;
    await db
      .transaction(async (tx) => {
        await tx.update(users).set({ nickname: 'Saruman' }).where(eq(users.id, other.id));
        restored = restoreAccount(deps, access).catch((e: unknown) => e);
        await new Promise((r) => setTimeout(r, 250));
        // Далі перейменування мало б прочитати резервацію: тут одразу відкат, як після 409.
        throw new Error('rollback');
      })
      .catch(() => {});
    expect(await restored!).toEqual({ nicknameChanged: false });
    expect((await userRow(u.id)).nickname).toBe('Saruman');
  });
});
