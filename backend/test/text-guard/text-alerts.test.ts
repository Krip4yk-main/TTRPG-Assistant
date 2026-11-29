import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { createApp } from '../../src/app.js';
import { checkNicknames } from '../../src/cli/check-nicknames.js';
import {
  games,
  moderationLog,
  notifications,
  ratings,
  textAlerts,
  userProfiles,
  users,
} from '../../src/db/schema/index.js';
import { TEXT_CHECK_LIMIT } from '../../src/http/security.js';
import { logger } from '../../src/lib/logger.js';
import { sendModerationDigest } from '../../src/moderation/digest.js';
import {
  anonymiseErasedAuthors,
  reconcileTextAlerts,
  syncTextAlerts,
  wholeGameTarget,
} from '../../src/text-guard/alerts.js';
import { checkField } from '../../src/text-guard/texts.js';
import { restoreAccount } from '../../src/users/restore.service.js';
import { deleteAccount, eraseAccount, eraseDeletedAccount } from '../../src/users/users.service.js';
import { closeDeps, createUser, failingDb, resetDb, testDeps } from '../helpers.js';
import { harness } from '../games/fixtures.js';
import { at, DAY, ratingFixtures } from '../ratings/fixtures.js';

const deps = await testDeps();
const { db, redis } = deps;
const app = createApp(deps);
const { login, call, createGame, userWithAge, validGame } = harness(deps, app);
const fx = ratingFixtures(db);

/** Заборонений і підозрілий тексти та ніки (мовні, без слів словника). */
const BAD = 'Почему только сейчас';
const ODD = 'Гра про героя на ім’я Алёна';
const ODD2 = 'Гра про героїню на ім’я Алёна';
const BAD_NICK = 'Сейчас_Hero';
const ODD_NICK = 'Алёна_Hero';

beforeEach(async () => {
  await redis.flushdb();
  await resetDb(db);
});
afterAll(async () => {
  await redis.flushdb();
  await closeDeps(deps);
});

const alerts = () => db.select().from(textAlerts).orderBy(textAlerts.id);
const nickOf = async (id: number) =>
  (await db.select().from(users).where(eq(users.id, id)))[0]!.nickname;
const brief = async () =>
  (await alerts()).map((a) => [a.source, a.field, a.supersededAt ? 'past' : a.adminState]);
const mine = async (cookie: string) =>
  (await call('get', '/api/me/text-alerts', cookie)).body.items as {
    id: number;
    field: string;
    cause: string;
  }[];
const blocked = (field: string) => ({ error: { code: 'TEXT_LANGUAGE', details: { field } } });

async function staff(role: 'moderator' | 'admin' | 'owner') {
  const u = await createUser(db, { role, nickname: role });
  return { ...u, cookie: await login(u.id) };
}
const decide = (id: number, cookie: string, action: string) =>
  call('post', `/api/admin/text-alerts/${id}`, cookie, { action });
const queue = (cookie: string, query = '') => call('get', `/api/admin/text-alerts${query}`, cookie);

it('fixtures have the expected verdicts', () => {
  expect(checkField('bio', [BAD]).verdict).toBe('block');
  expect(checkField('bio', [ODD]).verdict).toBe('suspect');
  expect(checkField('bio', [ODD2]).verdict).toBe('suspect');
  expect(checkField('nickname', [BAD_NICK]).verdict).toBe('block');
  expect(checkField('nickname', [ODD_NICK]).verdict).toBe('suspect');
});

describe('nicknames', () => {
  it('change: blocked 422, suspect saved with an alert, a clean one closes it', async () => {
    const u = await userWithAge(30, 'Hero');
    const change = (nickname: string) => call('patch', '/api/me/nickname', u.cookie, { nickname });
    const bad = await change(BAD_NICK);
    expect([bad.status, bad.body]).toEqual([422, { error: { code: 'NICKNAME_NOT_ALLOWED' } }]);
    expect(await nickOf(u.id)).toBe('Hero');
    expect(await alerts()).toEqual([]);

    expect((await change(ODD_NICK)).status).toBe(200);
    expect(await brief()).toEqual([['nickname', 'nickname', 'open']]);
    const [a] = await alerts();
    expect(a).toMatchObject({ userId: u.id, entityId: u.id, text: ODD_NICK });
    expect(a!.reasons[0]).toMatchObject({ category: 'russian' });

    expect((await change('Hero2')).status).toBe(200);
    expect(await brief()).toEqual([['nickname', 'nickname', 'past']]);
  });

  it('an existing nickname that breaks the rules can be saved unchanged', async () => {
    const u = await userWithAge(30, BAD_NICK);
    const same = await call('patch', '/api/me/nickname', u.cookie, { nickname: BAD_NICK });
    expect(same.status).toBe(200);
  });

  it('complete-profile: blocked keeps the registration open; suspect passes with an alert', async () => {
    const u = await createUser(db, { status: 'pending' });
    const cookie = await login(u.id);
    const send = (nickname: string) =>
      call('post', '/api/me/complete-profile', cookie, { nickname, birthDate: '1990-05-05' });
    expect((await send(BAD_NICK)).body.error.code).toBe('NICKNAME_NOT_ALLOWED');
    expect((await db.select().from(users))[0]).toMatchObject({ status: 'pending', nickname: null });
    expect((await send(ODD_NICK)).status).toBe(200);
    expect(await brief()).toEqual([['nickname', 'nickname', 'open']]);
  });

  it('restore with a fallback nickname is not checked; alerts of the old one are past', async () => {
    const u = await userWithAge(30, 'Hero');
    await call('patch', '/api/me/nickname', u.cookie, { nickname: ODD_NICK });
    await deleteAccount(deps, u.id);
    // Попередній образ віддав нік іншому: відновлення видає похідний.
    await createUser(db, { nickname: ODD_NICK });
    const [row] = await db.select().from(users).where(eq(users.id, u.id));
    const done = await restoreAccount(deps, {
      userId: u.id,
      deletedAt: row!.deletedAt!.getTime(),
      consume: async () => true,
    });
    expect(done.nicknameChanged).toBe(true);
    expect(await brief()).toEqual([['nickname', 'nickname', 'past']]);
  });
});

describe('profile', () => {
  const patch = (cookie: string, body: object) => call('patch', '/api/me/profile', cookie, body);

  it('bio: blocked with the field; suspect saved with an alert; an old bad one does not block other fields', async () => {
    const u = await userWithAge(30, 'Hero');
    const res = await patch(u.cookie, { bio: BAD });
    expect([res.status, res.body]).toEqual([422, blocked('bio')]);
    expect((await patch(u.cookie, { bio: ODD })).status).toBe(200);
    expect(await brief()).toEqual([['profile', 'bio', 'open']]);
    await db.update(userProfiles).set({ bio: BAD }).where(eq(userProfiles.userId, u.id));
    expect((await patch(u.cookie, { bio: BAD, city: 'Львів' })).status).toBe(200);
    expect(await brief()).toEqual([['profile', 'bio', 'open']]);
  });

  it('a hidden bio is private: not checked until shown, hiding closes the alert', async () => {
    const u = await userWithAge(30, 'Hero');
    const hide = (bio: boolean) => ({ privacy: { bio } });
    expect((await patch(u.cookie, { bio: BAD, ...hide(false) })).status).toBe(200);
    expect(await alerts()).toEqual([]);
    expect((await patch(u.cookie, hide(true))).body).toEqual(blocked('bio'));
    await patch(u.cookie, { bio: ODD });
    expect(await alerts()).toEqual([]);
    expect((await patch(u.cookie, hide(true))).status).toBe(200);
    expect(await brief()).toEqual([['profile', 'bio', 'open']]);
    await patch(u.cookie, hide(false));
    expect(await brief()).toEqual([['profile', 'bio', 'past']]);
  });
});

describe('games', () => {
  const TEXTS: Record<string, unknown> = {
    title: BAD,
    description: BAD,
    requirements: BAD,
    applicationQuestions: ['Який у вас досвід у грі?', BAD],
    customWarnings: [BAD],
    lines: { warningIds: [], custom: [BAD] },
    veils: { warningIds: [], custom: ['Павуки', BAD] },
  };

  it.each(Object.keys(TEXTS))('%s: a draft only raises an alert, publishing refuses', async (f) => {
    const gm = await userWithAge(30, 'Gm');
    const id = await createGame(gm.cookie, { [f]: TEXTS[f] });
    expect(await brief()).toEqual([['game', f, 'open']]);
    const res = await call('post', `/api/games/${id}/publish`, gm.cookie);
    expect([res.status, res.body]).toEqual([422, blocked(f)]);
    const [g] = await db.select().from(games).where(eq(games.id, id));
    expect([g!.status, g!.publishedAt]).toEqual(['draft', null]);
  });

  it('a published game: only changed fields are checked', async () => {
    const gm = await userWithAge(30, 'Gm');
    const id = await createGame(gm.cookie, {}, true);
    const save = (body: object) => call('patch', `/api/games/${id}`, gm.cookie, body);
    const res = await save({ requirements: BAD });
    expect([res.status, res.body]).toEqual([422, blocked('requirements')]);
    // Старий текст, що не пройшов би перевірку: решту полів зберегти можна (і його самого — теж).
    await db
      .update(games)
      .set({ description: BAD, applicationQuestions: [BAD] })
      .where(eq(games.id, id));
    const full = await validGame({ description: BAD, applicationQuestions: [BAD] });
    expect((await save({ ...full, title: 'Нова назва' })).status).toBe(200);
    expect(await alerts()).toEqual([]);
    expect((await save({ description: `${BAD}!` })).body).toEqual(blocked('description'));
    expect((await save({ description: ODD })).status).toBe(200);
    expect(await brief()).toEqual([['game', 'description', 'open']]);
  });

  it('editing a draft never refuses, publishing after the fix passes', async () => {
    const gm = await userWithAge(30, 'Gm');
    const id = await createGame(gm.cookie);
    const save = (description: string) =>
      call('patch', `/api/games/${id}`, gm.cookie, { description });
    expect((await save(BAD)).status).toBe(200);
    expect(await brief()).toEqual([['game', 'description', 'open']]);
    expect((await save('Звичайний опис')).status).toBe(200);
    expect((await call('post', `/api/games/${id}/publish`, gm.cookie)).status).toBe(200);
    expect(await brief()).toEqual([['game', 'description', 'past']]);
  });

  it('publishing a suspect draft keeps one alert; a fix supersedes it, the same text reopens it', async () => {
    const gm = await userWithAge(30, 'Gm');
    const id = await createGame(gm.cookie, { description: ODD }, true);
    expect(await brief()).toEqual([['game', 'description', 'open']]);
    const save = (description: string) =>
      call('patch', `/api/games/${id}`, gm.cookie, { description });
    await save(ODD2);
    expect(await brief()).toEqual([
      ['game', 'description', 'past'],
      ['game', 'description', 'open'],
    ]);
    await save('Звичайний опис');
    expect(await brief()).toEqual([
      ['game', 'description', 'past'],
      ['game', 'description', 'past'],
    ]);
    const mod = await staff('moderator');
    const [first] = await alerts();
    await decide(first!.id, mod.cookie, 'handled');
    await save(ODD);
    expect((await brief())[0]).toEqual(['game', 'description', 'open']);
    expect(await alerts()).toHaveLength(2);
  });

  it('cloning a published game creates a draft: alerts, no refusal', async () => {
    const gm = await userWithAge(30, 'Gm');
    const id = await createGame(gm.cookie, {}, true);
    await db.update(games).set({ description: BAD }).where(eq(games.id, id));
    const res = await call('post', `/api/games/${id}/clone`, gm.cookie);
    expect(res.status).toBe(201);
    const [a] = await alerts();
    expect(a).toMatchObject({ source: 'game', field: 'description', entityId: res.body.id });
  });

  it('private and reference fields are not checked', async () => {
    const gm = await userWithAge(30, 'Gm');
    await createGame(
      gm.cookie,
      {
        address: BAD,
        city: BAD,
        platform: BAD,
        channelLinks: [{ label: BAD, url: 'https://example.com' }],
      },
      true,
    );
    expect(await alerts()).toEqual([]);
  });

  it('parallel saves of suspect texts leave exactly one current alert', async () => {
    const gm = await userWithAge(30, 'Gm');
    const id = await createGame(gm.cookie, {}, true);
    await Promise.all(
      [ODD, ODD2, ODD, ODD2].map((description) =>
        call('patch', `/api/games/${id}`, gm.cookie, { description }),
      ),
    );
    const [g] = await db.select().from(games).where(eq(games.id, id));
    const current = (await alerts()).filter((a) => !a.supersededAt);
    expect(current.map((a) => a.text)).toEqual([g!.description]);
  });

  it('alerts follow the text in the database at the moment the author is free, not the request', async () => {
    const gm = await userWithAge(30, 'Gm');
    const id = await createGame(gm.cookie);
    await db.update(games).set({ description: ODD }).where(eq(games.id, id));
    let pending: Promise<number>;
    await db.transaction(async (tx) => {
      await tx.select().from(users).where(eq(users.id, gm.id)).for('update');
      pending = reconcileTextAlerts(db, wholeGameTarget(gm.id, id));
      await new Promise((r) => setTimeout(r, 200));
      await db.update(games).set({ description: ODD2 }).where(eq(games.id, id));
    });
    expect(await pending!).toBe(1);
    expect((await alerts()).map((x) => x.text)).toEqual([ODD2]);
  });

  it('a failing alert write does not fail the request and logs no text', async () => {
    const gm = await userWithAge(30, 'Gm');
    const id = await createGame(gm.cookie, { description: ODD });
    const log = vi.spyOn(logger, 'error').mockImplementation(() => {});
    try {
      const err = Object.assign(new Error(`Failed query: params: ${ODD}`), { code: 'ER_X' });
      await syncTextAlerts({ db: failingDb(db, err, 1) }, wholeGameTarget(gm.id, id));
      expect(log).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(log.mock.calls)).not.toContain('Алёна');
      expect(log.mock.calls[0]![0]).toMatchObject({ code: 'ER_X' });
    } finally {
      log.mockRestore();
    }
  });

  it('a request in flight writes no alert for an account deleted meanwhile', async () => {
    const gm = await userWithAge(30, 'Gm');
    const id = await createGame(gm.cookie, {});
    await db.update(games).set({ description: ODD }).where(eq(games.id, id));
    await deleteAccount(deps, gm.id);
    expect(await reconcileTextAlerts(db, wholeGameTarget(gm.id, id))).toBe(0);
    expect(await alerts()).toEqual([]);
  });

  it('the snapshot is cut to 4000 code points', async () => {
    const gm = await userWithAge(30, 'Gm');
    await createGame(gm.cookie, { description: `${ODD} ${'слово '.repeat(800)}` });
    expect(Array.from((await alerts())[0]!.text)).toHaveLength(4000);
  });
});

describe('ratings', () => {
  async function setup() {
    const gm = await userWithAge(30, 'Gm');
    const a = await userWithAge(30, 'Alpha');
    const gameId = await fx.game(gm.id, { status: 'finished', finishedAt: at(Date.now()) });
    await fx.member(gameId, a.id, at(Date.now() - 10 * DAY));
    await fx.done(gameId, at(Date.now() - DAY), [a.id]);
    const rate = (comment: string) =>
      call('post', `/api/games/${gameId}/ratings`, a.cookie, {
        rateeId: gm.publicId,
        overall: 4,
        comment,
      });
    return { gm, a, gameId, rate };
  }

  it('blocked comment is refused; a suspect one raises an alert; hiding the text closes it', async () => {
    const { rate } = await setup();
    const res = await rate(BAD);
    expect([res.status, res.body]).toEqual([422, blocked('comment')]);
    expect(await db.select().from(ratings)).toEqual([]);
    expect((await rate(ODD)).status).toBe(201);
    expect(await brief()).toEqual([['rating', 'comment', 'open']]);
    const mod = await staff('moderator');
    const [r] = await db.select().from(ratings);
    await call('post', `/api/admin/ratings/${r!.id}/hide-text`, mod.cookie, { reason: 'x' });
    expect(await brief()).toEqual([['rating', 'comment', 'past']]);
  });

  it('a staff member never sees (or counts) an alert of a rating about themselves', async () => {
    const { gm, rate } = await setup();
    await rate(ODD);
    await db.update(users).set({ role: 'moderator' }).where(eq(users.id, gm.id));
    const cookie = await login(gm.id);
    const other = await staff('moderator');
    expect((await queue(cookie)).body.items).toEqual([]);
    expect((await queue(other.cookie)).body.items).toHaveLength(1);
    const [a] = await alerts();
    expect((await decide(a!.id, cookie, 'handled')).status).toBe(404);
    await sendModerationDigest(deps, new Date('2026-12-01T07:00:00.000Z'));
    expect((await db.select().from(notifications)).map((n) => n.userId)).toEqual([other.id]);
  });
});

describe('false alarms and the staff queue', () => {
  async function one() {
    const u = await userWithAge(30, 'Hero');
    await call('patch', '/api/me/profile', u.cookie, { bio: ODD });
    const [a] = await alerts();
    return { u, id: a!.id, mod: await staff('moderator') };
  }

  it('the user flag hides it only from the user', async () => {
    const { u, id, mod } = await one();
    const list = await call('get', '/api/me/text-alerts', u.cookie);
    expect(list.body.items).toEqual([
      {
        id,
        source: 'profile',
        field: 'bio',
        cause: 'language',
        game: null,
        text: ODD,
        createdAt: expect.any(String),
      },
    ]);
    const stranger = await userWithAge(30, 'Stranger');
    const flag = (cookie: string) => call('post', `/api/me/text-alerts/${id}/false-alarm`, cookie);
    expect((await flag(stranger.cookie)).status).toBe(404);
    expect((await flag(u.cookie)).status).toBe(204);
    expect((await flag(u.cookie)).status).toBe(204);
    expect(await mine(u.cookie)).toEqual([]);
    const open = (await queue(mod.cookie)).body.items;
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ id, state: 'open', userFalseAt: expect.any(String) });
    // Той самий текст після зміни назад — позначка діє; новий — нове попередження.
    await call('patch', '/api/me/profile', u.cookie, { bio: null });
    await call('patch', '/api/me/profile', u.cookie, { bio: ODD });
    expect(await mine(u.cookie)).toEqual([]);
    await call('patch', '/api/me/profile', u.cookie, { bio: ODD2 });
    expect(await mine(u.cookie)).toHaveLength(1);
  });

  it('the staff flag hides it from both; reopen returns it; everything is logged without the text', async () => {
    const { u, id, mod } = await one();
    const done = await decide(id, mod.cookie, 'false_alarm');
    expect(done.body).toMatchObject({
      state: 'false_alarm',
      decidedBy: { publicId: mod.publicId },
      author: { publicId: u.publicId, nickname: 'Hero' },
      text: ODD,
      own: false,
      erased: false,
    });
    expect(done.body.reasons.length).toBeGreaterThan(0);
    expect(await mine(u.cookie)).toEqual([]);
    expect((await queue(mod.cookie)).body.items).toEqual([]);
    expect((await queue(mod.cookie, '?state=history')).body.items).toHaveLength(1);
    const again = await decide(id, mod.cookie, 'handled');
    expect([again.status, again.body.error.code]).toEqual([409, 'TEXT_ALERT_RESOLVED']);
    expect((await decide(id, mod.cookie, 'reopen')).body).toMatchObject({
      state: 'open',
      decidedBy: null,
    });
    expect(await mine(u.cookie)).toHaveLength(1);
    // «Розглянуто» попередження автора не знімає.
    await decide(id, mod.cookie, 'handled');
    expect(await mine(u.cookie)).toHaveLength(1);
    const log = await db.select().from(moderationLog);
    expect(log.map((l) => [l.action, l.targetType, l.targetId, l.actorId])).toEqual(
      ['false_alarm', 'reopen', 'handled'].map((x) => [
        `text_alert.${x}`,
        'text_alert',
        id,
        mod.id,
      ]),
    );
    expect(JSON.stringify(log)).not.toContain('Алёна');
  });

  it('two moderators at once: one wins', async () => {
    const { id, mod } = await one();
    const other = await staff('admin');
    const res = await Promise.all([
      decide(id, mod.cookie, 'false_alarm'),
      decide(id, other.cookie, 'handled'),
    ]);
    expect(res.map((r) => r.status).sort()).toEqual([200, 409]);
  });

  it('rights: user 403, guest 401; visibility by author role; nobody acts on their own', async () => {
    const { u, id, mod } = await one();
    expect((await queue(u.cookie)).status).toBe(403);
    expect((await decide(id, u.cookie, 'handled')).status).toBe(403);
    expect((await queue('nri_csrf=t')).status).toBe(401);
    expect((await call('get', '/api/me/text-alerts')).status).toBe(401);
    expect((await decide(id, mod.cookie, 'nope')).status).toBe(400);

    await call('patch', '/api/me/profile', mod.cookie, { bio: ODD });
    const modAlert = (await alerts())[1]!.id;
    expect((await queue(mod.cookie)).body.items.map((i: { id: number }) => i.id)).toEqual([id]);
    expect((await decide(modAlert, mod.cookie, 'handled')).status).toBe(404);
    const owner = await staff('owner');
    await call('patch', '/api/me/profile', owner.cookie, { bio: ODD });
    const ownAlert = (await alerts())[2]!.id;
    const items = (await queue(owner.cookie)).body.items as { id: number; own: boolean }[];
    expect(items.map((i) => [i.id, i.own])).toEqual([
      [ownAlert, true],
      [modAlert, false],
      [id, false],
    ]);
    expect((await decide(ownAlert, owner.cookie, 'handled')).status).toBe(403);
    expect((await decide(modAlert, owner.cookie, 'handled')).status).toBe(200);
  });

  it('pages by cursor; game alerts carry the game', async () => {
    const { mod } = await one();
    const gm = await userWithAge(30, 'Gm');
    const gameId = await createGame(gm.cookie, { description: ODD, requirements: ODD2 });
    const p1 = (await queue(mod.cookie, '?limit=2')).body;
    expect(p1.items).toHaveLength(2);
    expect(p1.items[0].game).toEqual({
      id: gameId,
      title: 'Прокляття Страда',
      published: false,
    });
    const p2 = (await queue(mod.cookie, `?limit=2&cursor=${p1.nextCursor}`)).body;
    expect(p2.items).toHaveLength(1);
    expect(p2.nextCursor).toBeNull();
    expect((await mine(gm.cookie)).map((i) => i.field).sort()).toEqual([
      'description',
      'requirements',
    ]);
  });

  it('an alert whose text was changed stays in the open queue with the mark', async () => {
    const { u, mod } = await one();
    await call('patch', '/api/me/profile', u.cookie, { bio: 'Інакше' });
    expect(await mine(u.cookie)).toEqual([]);
    const items = (await queue(mod.cookie)).body.items;
    expect(items[0]).toMatchObject({ text: ODD, supersededAt: expect.any(String) });
  });
});

describe('digest', () => {
  const WINTER_9 = new Date('2026-12-01T07:00:00.000Z');

  it('counts open alerts visible to each recipient, own excluded', async () => {
    const mod = await staff('moderator');
    const owner = await staff('owner');
    const u = await userWithAge(30, 'Hero');
    for (const c of [mod.cookie, owner.cookie, u.cookie]) {
      await call('patch', '/api/me/profile', c, { bio: ODD });
    }
    await sendModerationDigest(deps, WINTER_9);
    const rows = await db.select().from(notifications);
    expect(Object.fromEntries(rows.map((n) => [n.userId, n.payload]))).toEqual({
      [mod.id]: expect.objectContaining({ count: 0, appeals: 0, texts: 1 }),
      [owner.id]: expect.objectContaining({ count: 0, appeals: 0, texts: 2 }),
    });
  });

  it('nothing open → no digest', async () => {
    const mod = await staff('moderator');
    const u = await userWithAge(30, 'Hero');
    await call('patch', '/api/me/profile', u.cookie, { bio: ODD });
    await decide((await alerts())[0]!.id, mod.cookie, 'handled');
    expect(await sendModerationDigest(deps, WINTER_9)).toEqual([]);
  });
});

describe('deleted and erased authors', () => {
  async function withAlerts() {
    const u = await userWithAge(30, 'Hero');
    await call('patch', '/api/me/nickname', u.cookie, { nickname: ODD_NICK });
    const gameId = await createGame(u.cookie, { description: ODD });
    expect(await alerts()).toHaveLength(2);
    return { u, gameId, mod: await staff('moderator') };
  }
  const expectErased = async (modCookie: string) => {
    const rows = await alerts();
    expect(rows).toHaveLength(2);
    for (const a of rows) {
      expect(a).toMatchObject({ userId: null, entityId: 0, text: '', reasons: [] });
    }
    expect(new Set(rows.map((a) => a.textHash)).size).toBe(2);
    expect((await queue(modCookie)).body.items).toEqual([]);
    const history = (await queue(modCookie, '?state=history')).body.items;
    expect(history).toHaveLength(2);
    expect(history[0]).toMatchObject({ erased: true, author: null, game: null, text: '' });
    expect((await decide(rows[0]!.id, modCookie, 'handled')).status).toBe(404);
  };

  it('soft delete: staff still see them, after restoring the author does too', async () => {
    const { u, mod } = await withAlerts();
    await deleteAccount(deps, u.id);
    const items = (await queue(mod.cookie)).body.items;
    expect(items).toHaveLength(2);
    expect(items[0].author).toMatchObject({ publicId: u.publicId, nickname: null });
    const [row] = await db.select().from(users).where(eq(users.id, u.id));
    await restoreAccount(deps, {
      userId: u.id,
      deletedAt: row!.deletedAt!.getTime(),
      consume: async () => true,
    });
    expect(await mine(await login(u.id))).toHaveLength(2);
  });

  it('erase forever anonymises, rows stay', async () => {
    const { u, mod } = await withAlerts();
    await eraseAccount(deps, u.id);
    await expectErased(mod.cookie);
  });

  it('erasing an already deleted account does the same', async () => {
    const { u, mod } = await withAlerts();
    await deleteAccount(deps, u.id);
    const [row] = await db.select().from(users).where(eq(users.id, u.id));
    await eraseDeletedAccount(deps, {
      userId: u.id,
      deletedAt: row!.deletedAt!.getTime(),
      consume: async () => true,
    });
    await expectErased(mod.cookie);
  });

  it('the daily sweep covers an account erased by the previous image, not a soft-deleted one', async () => {
    const { u, mod } = await withAlerts();
    await deleteAccount(deps, u.id);
    expect(await anonymiseErasedAuthors(deps)).toBe(0);
    await db
      .update(users)
      .set({ birthDate: null, deletedNickname: null })
      .where(eq(users.id, u.id));
    expect(await anonymiseErasedAuthors(deps)).toBe(2);
    await expectErased(mod.cookie);
    expect(await anonymiseErasedAuthors(deps)).toBe(0);
  });
});

describe('POST /api/text-check', () => {
  const check = (cookie: string | undefined, text: unknown) =>
    call('post', '/api/text-check', cookie, { text });

  it('answers suspect or not, stores nothing, needs a session', async () => {
    const u = await userWithAge(30, 'Hero');
    expect((await check(u.cookie, 'Привіт, хочу грати')).body).toEqual({ suspect: false });
    expect((await check(u.cookie, ODD)).body).toEqual({ suspect: true });
    expect((await check(u.cookie, BAD)).body).toEqual({ suspect: true });
    expect((await check(undefined, BAD)).status).toBe(401);
    expect((await check(u.cookie, 'а'.repeat(20_001))).status).toBe(400);
    expect(await alerts()).toEqual([]);
  });

  it('is limited per user', async () => {
    const u = await userWithAge(30, 'Hero');
    const other = await userWithAge(30, 'Other');
    for (let i = 0; i < TEXT_CHECK_LIMIT; i++) {
      expect((await check(u.cookie, 'x')).status).toBe(200);
    }
    expect((await check(u.cookie, 'x')).status).toBe(429);
    expect((await check(other.cookie, 'x')).status).toBe(200);
  });
});

describe('check:nicknames', () => {
  it('reports without nicknames; --apply creates alerts once; flags survive a repeat', async () => {
    const bad = await createUser(db, { nickname: BAD_NICK });
    const odd = await createUser(db, { nickname: ODD_NICK });
    await createUser(db, { nickname: 'Hero' });
    await createUser(db, { nickname: null, status: 'pending' });
    const report = await checkNicknames(db, { apply: false });
    expect(report).toMatchObject({ checked: 3, raised: 0, failed: [] });
    expect(report.found).toEqual([
      { userId: bad.id, publicId: bad.publicId, verdict: 'block', categories: ['russian'] },
      { userId: odd.id, publicId: odd.publicId, verdict: 'suspect', categories: ['russian'] },
    ]);
    expect(await alerts()).toEqual([]);

    expect((await checkNicknames(db, { apply: true })).raised).toBe(2);
    await db
      .update(textAlerts)
      .set({ adminState: 'handled' })
      .where(and(eq(textAlerts.userId, bad.id)));
    expect((await checkNicknames(db, { apply: true })).raised).toBe(0);
    expect(await brief()).toEqual([
      ['nickname', 'nickname', 'handled'],
      ['nickname', 'nickname', 'open'],
    ]);
  });
});
