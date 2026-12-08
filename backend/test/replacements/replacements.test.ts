import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { eq } from 'drizzle-orm';
import { defaultNotificationPrefs } from '@nri/shared';
import { createApp } from '../../src/app.js';
import {
  authIdentities,
  availabilitySlots,
  gameApplications,
  gameMembers,
  games,
  gameSessions,
  gmBlacklist,
  notificationPrefs,
  notifications,
  sessionRsvp,
  userProfiles,
} from '../../src/db/schema/index.js';
import { buttonsFor } from '../../src/notifications/telegram-outbox.js';
import { invitesOfSession } from '../../src/replacements/replacements.service.js';
import { closeDeps, resetDb, testDeps } from '../helpers.js';
import { harness } from '../games/fixtures.js';

const deps = await testDeps();
const { db, redis } = deps;
const app = createApp(deps);
const { userWithAge, call, createGame } = harness(deps, app);
const KEY = 'test-internal-key-0123456789abcdefghij';
const HOUR = 3_600_000;

beforeEach(async () => {
  await redis.flushdb();
  await resetDb(db);
});
afterAll(async () => {
  await redis.flushdb();
  await closeDeps(deps);
});

const action = (body: Record<string, unknown>) =>
  request(app).post('/api/internal/telegram/action').set('X-Internal-Key', KEY).send(body);

let tg = 7000;
/**
 * Людина для заміни: Telegram прив'язано, згода (Telegram-категорія `replacements`) як задано,
 * увесь тиждень вільний (або нічого не позначено — «невідомо»).
 */
async function person(
  name: string,
  opts: { consent?: boolean; free?: boolean; city?: string; age?: number } = {},
) {
  const u = await userWithAge(opts.age ?? 25, name);
  const telegramId = String(++tg);
  await db
    .insert(authIdentities)
    .values({ userId: u.id, provider: 'telegram', subject: telegramId });
  const d = defaultNotificationPrefs();
  await db.insert(notificationPrefs).values({
    userId: u.id,
    telegram: { ...d.telegram, replacements: opts.consent ?? true },
    reminderOffsets: d.reminderOffsets,
  });
  if (opts.free ?? true) {
    await db.insert(availabilitySlots).values(
      [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
        userId: u.id,
        weekday,
        startMin: 0,
        endMin: 1440,
      })),
    );
  }
  if (opts.city) await db.insert(userProfiles).values({ userId: u.id, city: opts.city });
  return { ...u, telegramId };
}

/** Гра майстра (кампанія онлайн, до 5 гравців) з одним учасником і сесією через `inHours`. */
let games_n = 0;
async function setup(inHours = 24, patch: Record<string, unknown> = {}) {
  const n = ++games_n;
  const gm = await userWithAge(35, `Майстер${n}`);
  const gameId = await createGame(gm.cookie, patch, true);
  const member = await userWithAge(28, `Учасник${n}`);
  await db.insert(gameMembers).values({ gameId, userId: member.id });
  const [s] = await db
    .insert(gameSessions)
    .values({
      gameId,
      startsAt: new Date(Date.now() + inHours * HOUR),
      durationMinutes: 180,
      origin: 'manual',
    })
    .$returningId();
  return { gm, gameId, member, sessionId: s!.id };
}

const status = (cookie: string, sessionId: number) =>
  call('get', `/api/sessions/${sessionId}/replacement`, cookie);
const summon = (cookie: string, sessionId: number) =>
  call('post', `/api/sessions/${sessionId}/replacement`, cookie);

describe('«Покликати на заміну» (План 74)', () => {
  it('status: GM only; soon session with a free seat — available; too early — not_soon', async () => {
    const { gm, member, sessionId } = await setup(24);
    const res = await status(gm.cookie, sessionId);
    expect(res.status).toBe(200);
    expect(res.body, JSON.stringify(res.body)).toEqual({
      available: true,
      block: null,
      call: null,
    });
    expect((await status(member.cookie, sessionId)).status).toBe(403);
    const far = await setup(72);
    expect((await status(far.gm.cookie, far.sessionId)).body.block).toBe('not_soon');
  });

  it('full game: only a «не буду» opens the button', async () => {
    const { gm, gameId, member, sessionId } = await setup(24);
    await db.update(games).set({ maxPlayers: 1 }).where(eq(games.id, gameId));
    expect((await status(gm.cookie, sessionId)).body.block).toBe('no_gap');
    await db.insert(sessionRsvp).values({ sessionId, userId: member.id, status: 'not_going' });
    expect((await status(gm.cookie, sessionId)).body.available).toBe(true);
  });

  it('invites only consenting people who are free, not in the game and not blocked; once per session', async () => {
    const { gm, sessionId } = await setup(24);
    const ok = await person('Вільна');
    await person('Без згоди', { consent: false });
    await person('Невідомо', { free: false });
    const applied = await person('Вже подала');
    const blocked = await person('У чорному списку');
    await db.insert(gmBlacklist).values({ gmUserId: gm.id, userId: blocked.id });
    const young = await person('Замолода', { age: 15 });
    const gameId = (await db.select({ id: games.id }).from(games))[0]!.id;
    await db.update(games).set({ ageRating: '18+' }).where(eq(games.id, gameId));
    const apply = await call('post', `/api/games/${gameId}/applications`, applied.cookie, {
      warningsAccepted: true,
      answers: [],
    });
    expect(apply.status).toBe(201);

    const res = await summon(gm.cookie, sessionId);
    expect(res.status).toBe(200);
    expect(res.body.invited).toBe(1);
    expect(res.body.status.block).toBe('called');
    const invites = await invitesOfSession(deps, sessionId);
    expect(invites).toEqual([{ userId: ok.id, status: 'pending' }]);
    expect(invites.some((i) => i.userId === young.id)).toBe(false);
    const [note] = await db.select().from(notifications).where(eq(notifications.userId, ok.id));
    expect(note!.type).toBe('session.replacement_call');
    expect(note!.category).toBe('replacements');
    expect(buttonsFor(note!)).toEqual([
      { action: 'replace', inviteId: expect.any(Number), value: 'want' },
      { action: 'replace', inviteId: expect.any(Number), value: 'no' },
      { action: 'replace', inviteId: expect.any(Number), value: 'stop' },
    ]);
    // Удруге — ні.
    const again = await summon(gm.cookie, sessionId);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('REPLACEMENT_UNAVAILABLE');
  });

  it('offline game: only people from the same city; nobody found — nothing recorded, can retry', async () => {
    const { gm, sessionId } = await setup(24, { format: 'offline', city: 'Львів', platform: null });
    await person('Київ', { city: 'Київ' });
    await person('Без міста');
    const none = await summon(gm.cookie, sessionId);
    expect(none.body.invited).toBe(0);
    expect(none.body.status.available).toBe(true);
    const lviv = await person('Львів', { city: 'львів ' });
    const res = await summon(gm.cookie, sessionId);
    expect(res.body.invited).toBe(1);
    expect((await invitesOfSession(deps, sessionId)).map((i) => i.userId)).toEqual([lviv.id]);
  });

  it('Telegram «Хочу»: application marked as replacement even when the campaign is already running', async () => {
    const { gm, gameId, sessionId } = await setup(24);
    await db
      .update(games)
      .set({ status: 'started', showWhenFull: false })
      .where(eq(games.id, gameId));
    const p = await person('Заміна');
    expect((await summon(gm.cookie, sessionId)).body.invited).toBe(1);
    const [inv] = await invitesOfSession(deps, sessionId);
    const [row] = await db
      .select({ id: notifications.payload })
      .from(notifications)
      .where(eq(notifications.userId, p.id));
    const inviteId = (row!.id as { replacementInviteId: number }).replacementInviteId;
    expect(inv!.status).toBe('pending');
    const res = await action({
      telegramId: p.telegramId,
      action: 'replace',
      id: inviteId,
      value: 'want',
    });
    expect(res.status).toBe(200);
    expect(res.body.result).toBe('replace_applied');
    const [app1] = await db
      .select()
      .from(gameApplications)
      .where(eq(gameApplications.userId, p.id));
    expect(app1!.replacement).toBe(true);
    expect(app1!.status).toBe('pending');
    expect((await invitesOfSession(deps, sessionId))[0]!.status).toBe('applied');
    const list = await call('get', `/api/games/${gameId}/applications`, gm.cookie);
    expect(list.body.find((a: { id: number }) => a.id === app1!.id).replacement).toBe(true);
    // Повтор — той самий стан.
    const again = await action({
      telegramId: p.telegramId,
      action: 'replace',
      id: inviteId,
      value: 'want',
    });
    expect(again.body.result).toBe('replace_applied');
  });

  it('Telegram «Ні, дякую», «Більше не кликати», questions → site, someone else’s invite → 404', async () => {
    const { gm, gameId, sessionId } = await setup(24);
    const a = await person('Відмова');
    const b = await person('Стоп');
    await summon(gm.cookie, sessionId);
    const ids = new Map<number, number>();
    for (const n of await db.select().from(notifications)) {
      const p = n.payload as { replacementInviteId?: number };
      if (p.replacementInviteId) ids.set(n.userId, p.replacementInviteId);
    }
    const no = await action({
      telegramId: a.telegramId,
      action: 'replace',
      id: ids.get(a.id),
      value: 'no',
    });
    expect(no.body.result).toBe('replace_declined');
    const foreign = await action({
      telegramId: a.telegramId,
      action: 'replace',
      id: ids.get(b.id),
      value: 'want',
    });
    expect(foreign.status).toBe(404);
    const stop = await action({
      telegramId: b.telegramId,
      action: 'replace',
      id: ids.get(b.id),
      value: 'stop',
    });
    expect(stop.body.result).toBe('replace_stopped');
    const [prefs] = await db
      .select()
      .from(notificationPrefs)
      .where(eq(notificationPrefs.userId, b.id));
    expect(prefs!.telegram.replacements).toBe(false);

    // Гра з питаннями до заявки: «Хочу» веде на сайт.
    const other = await setup(24, { applicationQuestions: ['Чому ця гра?'] });
    const c = await person('Питання');
    await summon(other.gm.cookie, other.sessionId);
    const [n] = await db.select().from(notifications).where(eq(notifications.userId, c.id));
    const site = await action({
      telegramId: c.telegramId,
      action: 'replace',
      id: (n!.payload as { replacementInviteId: number }).replacementInviteId,
      value: 'want',
    });
    expect(site.body.result).toBe('replace_site');
    expect(gameId).toBeGreaterThan(0);
  });
});
