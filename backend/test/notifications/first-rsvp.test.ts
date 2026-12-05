import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { and, asc, eq } from 'drizzle-orm';
import { createApp } from '../../src/app.js';
import {
  authIdentities,
  gameSessions,
  notifications,
  telegramOutbox,
} from '../../src/db/schema/index.js';
import { dispatchEvents } from '../../src/notifications/dispatcher.js';
import { closeDeps, resetDb, testDeps } from '../helpers.js';
import { harness } from '../games/fixtures.js';

/** План 64: «Будете?» одразу після прийняття заявки й вимкнення сповіщень на сайті. */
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
const DAY = 86_400_000;

/** Гра з рівно однією майбутньою сесією (`window` — приблизний час) чи без сесій (`null`). */
async function setup(next: { window: number | null } | null) {
  const gm = await userWithAge(30, 'Gm');
  const p = await userWithAge(25, 'Player');
  await db.insert(authIdentities).values({ userId: p.id, provider: 'telegram', subject: '9100' });
  const gameId = await createGame(gm.cookie, {}, true);
  await db.delete(gameSessions).where(eq(gameSessions.gameId, gameId));
  let sessionId: number | null = null;
  if (next) {
    const [r] = await db
      .insert(gameSessions)
      .values({
        gameId,
        startsAt: new Date(Math.ceil((Date.now() + 3 * DAY) / 60_000) * 60_000),
        durationMinutes: 240,
        status: 'scheduled',
        origin: 'manual',
        startWindowMinutes: next.window,
      })
      .$returningId();
    sessionId = r!.id;
  }
  const a = await call('post', `/api/games/${gameId}/applications`, p.cookie, APPLY);
  return { gm, p, gameId, sessionId, applicationId: a.body.id as number };
}

async function approve(s: Awaited<ReturnType<typeof setup>>) {
  await dispatchEvents(deps);
  await db.delete(notifications);
  await db.delete(telegramOutbox);
  expect(
    (await call('post', `/api/applications/${s.applicationId}/approve`, s.gm.cookie)).status,
  ).toBe(200);
  await dispatchEvents(deps);
}

const firstRsvp = (userId: number) =>
  db
    .select()
    .from(notifications)
    .where(and(eq(notifications.userId, userId), eq(notifications.type, 'session.first_rsvp')));

describe('session.first_rsvp after approval', () => {
  it('an exact next session: «Will you come?» with RSVP buttons, right after «approved» in Telegram', async () => {
    const s = await setup({ window: null });
    await approve(s);
    const [n] = await firstRsvp(s.p.id);
    expect(n).toMatchObject({
      category: 'reminders',
      entityType: 'session',
      entityId: s.sessionId,
    });
    expect(n!.payload).toMatchObject({ gameId: s.gameId, sessionId: s.sessionId });
    const outbox = await db.select().from(telegramOutbox).orderBy(asc(telegramOutbox.id));
    expect(outbox.map((o) => o.kind)).toEqual(['application.approved', 'session.first_rsvp']);
    expect(outbox[1]!.buttons).toEqual([
      { action: 'rsvp', sessionId: s.sessionId, value: 'going' },
      { action: 'rsvp', sessionId: s.sessionId, value: 'not_going' },
    ]);
    // Майстрові — нічого.
    expect(await firstRsvp(s.gm.id)).toHaveLength(0);
  });

  it('no session or only an approximate time: «remind the GM», no buttons', async () => {
    for (const next of [null, { window: 120 }]) {
      await resetDb(db);
      const s = await setup(next);
      await approve(s);
      const [n] = await firstRsvp(s.p.id);
      expect(n!.payload).toMatchObject({ gameId: s.gameId, noTime: true });
      expect((n!.payload as { sessionId?: number }).sessionId).toBeUndefined();
      const [o] = await db
        .select()
        .from(telegramOutbox)
        .where(eq(telegramOutbox.kind, 'session.first_rsvp'));
      expect(o!.buttons).toBeNull();
    }
  });
});

describe('site prefs (План 64)', () => {
  it('«reminders» off on the site only: hidden on the site, still sent to Telegram; off in both — none', async () => {
    const s = await setup({ window: null });
    const prefs = (await call('get', '/api/me/notification-prefs', s.p.cookie)).body;
    await call('put', '/api/me/notification-prefs', s.p.cookie, {
      ...prefs,
      site: { ...prefs.site, reminders: false },
    });
    await approve(s);
    const [n] = await firstRsvp(s.p.id);
    expect(n!.siteHidden).toBe(true);
    const list = await call('get', '/api/me/notifications', s.p.cookie);
    expect(list.body.items.map((i: { type: string }) => i.type)).toEqual(['application.approved']);
    expect((await call('get', '/api/me/notifications/unread-count', s.p.cookie)).body.count).toBe(
      1,
    );
    expect((await db.select().from(telegramOutbox)).map((o) => o.kind).sort()).toEqual([
      'application.approved',
      'session.first_rsvp',
    ]);

    await call('put', '/api/me/notification-prefs', s.p.cookie, {
      ...prefs,
      telegram: { ...prefs.telegram, reminders: false },
      site: { ...prefs.site, reminders: false },
    });
    await db.delete(notifications);
    await db.delete(telegramOutbox);
    const g2 = await createGame(s.gm.cookie, {}, true);
    const a2 = await call('post', `/api/games/${g2}/applications`, s.p.cookie, APPLY);
    await dispatchEvents(deps);
    await call('post', `/api/applications/${a2.body.id}/approve`, s.gm.cookie);
    await dispatchEvents(deps);
    expect(await firstRsvp(s.p.id)).toHaveLength(0);
  });

  it('the most important categories cannot be turned off on the site', async () => {
    const u = await userWithAge(25, 'U');
    const prefs = (await call('get', '/api/me/notification-prefs', u.cookie)).body;
    for (const locked of ['applications', 'members', 'sessions', 'games', 'moderation']) {
      const res = await call('put', '/api/me/notification-prefs', u.cookie, {
        ...prefs,
        site: { ...prefs.site, [locked]: false },
      });
      expect(res.status, locked).toBe(400);
    }
  });
});
