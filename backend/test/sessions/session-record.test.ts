import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { createApp } from '../../src/app.js';
import {
  gameMembers,
  games,
  gameSessions,
  notes,
  notifications,
  sessionAttendance,
  users,
} from '../../src/db/schema/index.js';
import { loadFacts, sessionsOfUser } from '../../src/achievements/facts.js';
import { sessionAnchors } from '../../src/games/dead-games/rules.js';
import { openRatingSets } from '../../src/ratings/ratings.eligibility.js';
import { closeDeps, resetDb, testDeps } from '../helpers.js';
import { harness } from '../games/fixtures.js';

const deps = await testDeps();
const { db, redis } = deps;
const app = createApp(deps);
const h = harness(deps, app);

beforeEach(async () => {
  await redis.flushdb();
  await resetDb(db);
});
afterAll(() => closeDeps(deps));

const DAY = 86_400_000;
const at = (days: number) =>
  new Date(Math.floor((Date.now() + days * DAY) / 60_000) * 60_000).toISOString();

async function setup(kind: 'campaign' | 'oneshot' = 'campaign') {
  const gm = await h.userWithAge(30, 'gm_record');
  const id = await h.createGame(
    gm.cookie,
    { kind, recurrence: 'none', weekdays: [], startsAt: at(5), maxPlayers: 5, minPlayers: 1 },
    true,
  );
  const now = await h.userWithAge(25, 'pl_now');
  const left = await h.userWithAge(25, 'pl_left');
  await db.insert(gameMembers).values([
    { gameId: id, userId: now.id, role: 'player', joinedAt: new Date(Date.now() - DAY) },
    {
      gameId: id,
      userId: left.id,
      role: 'player',
      joinedAt: new Date(Date.now() - 9 * DAY),
      leftAt: new Date(Date.now() - 2 * DAY),
    },
  ]);
  const rows = await db.select({ id: users.id, publicId: users.publicId }).from(users);
  const pub = (u: { id: number }) => rows.find((r) => r.id === u.id)!.publicId;
  return { gm, id, now, left, pub };
}
const people = (id: number, cookie: string, q = '') =>
  h.call('get', `/api/games/${id}/session-people${q}`, cookie);
const add = (id: number, cookie: string, patch: object = {}) =>
  h.call('post', `/api/games/${id}/past-sessions`, cookie, {
    startsAt: at(-500),
    durationMinutes: 180,
    attendance: [],
    summary: null,
    ...patch,
  });
const marksOf = async (sessionId: number) =>
  new Map(
    (
      await db.select().from(sessionAttendance).where(eq(sessionAttendance.sessionId, sessionId))
    ).map((m) => [m.userId, m.present]),
  );

describe('минулі сесії, зіграні поза сайтом (План 81)', () => {
  it('майстер додає: у списку й літописі є; без сповіщень, оцінок і ачівок', async () => {
    const { gm, id, now, left, pub } = await setup();
    const list = await people(id, gm.cookie);
    expect(list.body.people).toEqual([
      { publicId: pub(left), nickname: 'pl_left', present: false, left: true },
      { publicId: pub(now), nickname: 'pl_now', present: true, left: false },
    ]);
    const res = await add(id, gm.cookie, {
      startsAt: at(-3),
      summary: 'Було весело',
      attendance: [
        { publicId: pub(now), present: true },
        { publicId: pub(left), present: true },
      ],
    });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      status: 'done',
      historyOnly: true,
      summary: 'Було весело',
      durationMinutes: 180,
    });
    expect(await marksOf(res.body.id)).toEqual(
      new Map([
        [now.id, true],
        [left.id, true],
      ]),
    );
    const at0 = new Date();
    expect((await sessionsOfUser(db, left.id, at0)).map((s) => s.id)).toEqual([res.body.id]);
    expect((await loadFacts(db, [left.id], at0)).facts.get(left.id)!.sessions).toEqual([]);
    expect(await openRatingSets(db, [id], at0)).toEqual([]);
    expect(await db.select().from(notifications)).toEqual([]);
    const seen = await h.call('get', `/api/games/${id}/sessions`, now.cookie);
    expect(seen.body.find((s: { id: number }) => s.id === res.body.id).historyOnly).toBe(true);
  });

  it('відмова: майбутнє, чужа людина, не майстер, ваншот, чернетка, скасована гра', async () => {
    const { gm, id, now } = await setup();
    expect((await add(id, gm.cookie, { startsAt: at(1) })).body.error.code).toBe(
      'SESSION_NOT_PAST',
    );
    expect((await add(id, gm.cookie, { startsAt: '1999-01-01T10:00:00.000Z' })).status).toBe(400);
    const alien = { attendance: [{ publicId: 'nobody', present: true }] };
    expect((await add(id, gm.cookie, alien)).status).toBe(400);
    expect((await add(id, now.cookie)).status).toBe(403);
    expect((await people(id, now.cookie)).status).toBe(403);
    for (const patch of [{ kind: 'oneshot' }, { status: 'cancelled' }, { status: 'draft' }]) {
      await db
        .update(games)
        .set({ kind: 'campaign', status: 'started', ...patch } as never)
        .where(eq(games.id, id));
      expect((await add(id, gm.cookie)).status, JSON.stringify(patch)).toBe(409);
    }
    await db.update(games).set({ status: 'finished' }).where(eq(games.id, id));
    expect((await add(id, gm.cookie)).status).toBe(201);
  });

  it('стара історія не робить нову гру «мертвою»', async () => {
    const { gm, id } = await setup();
    const before = (await sessionAnchors(db, [id])).get(id);
    expect((await add(id, gm.cookie)).status).toBe(201);
    expect((await sessionAnchors(db, [id])).get(id)).toEqual(before);
  });

  it('зайва з чужою нотаткою лишається скасованою — нотатка гравця не зникає', async () => {
    const { gm, id, now } = await setup();
    const { body } = await add(id, gm.cookie);
    await db.insert(notes).values({
      scope: 'session_private',
      gameId: id,
      sessionId: body.id,
      userId: now.id,
      body: 'Моя нотатка',
    } as never);
    const res = await h.call('post', `/api/sessions/${body.id}/not-held`, gm.cookie);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'cancelled', cancelReason: 'not_held' });
    expect(await db.select().from(notes)).toHaveLength(1);
    expect(await db.select().from(notifications)).toEqual([]);
  });

  it('зайву прибирають: рядок зникає зовсім', async () => {
    const { gm, id } = await setup();
    const { body } = await add(id, gm.cookie);
    const res = await h.call('post', `/api/sessions/${body.id}/not-held`, gm.cookie);
    expect(res.status).toBe(200);
    expect(res.body).toBeNull();
    expect(await db.select().from(gameSessions).where(eq(gameSessions.id, body.id))).toHaveLength(
      0,
    );
  });
});

describe('PUT /api/sessions/:id/record', () => {
  it('будь-коли: дата, тривалість, присутність — і тих, хто вже не в грі', async () => {
    const { gm, id, now, left, pub } = await setup();
    const [s] = await db.select().from(gameSessions).where(eq(gameSessions.gameId, id));
    const doneAt = new Date(Date.now() - 300 * DAY);
    await db
      .update(gameSessions)
      .set({ status: 'done', startsAt: new Date(at(-300)), doneAt, autoDone: true })
      .where(eq(gameSessions.id, s!.id));
    const put = (cookie: string, patch: object = {}) =>
      h.call('put', `/api/sessions/${s!.id}/record`, cookie, {
        startsAt: at(-290),
        durationMinutes: 120,
        attendance: [
          { publicId: pub(left), present: true },
          { publicId: pub(now), present: false },
        ],
        ...patch,
      });
    expect((await put(now.cookie)).status).toBe(403);
    expect((await put(gm.cookie, { startsAt: at(1) })).status).toBe(422);
    const res = await put(gm.cookie);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ startsAt: at(-290), durationMinutes: 120, status: 'done' });
    expect(res.body.autoDone).toBeUndefined();
    // Нова дата не відкриває оцінок наново: «проведено» лишається, яким було.
    const same = Math.abs(Date.parse(res.body.doneAt) - doneAt.getTime());
    expect(same).toBeLessThan(1000);
    expect(await marksOf(s!.id)).toEqual(
      new Map([
        // Гравець вступив пізніше: «не був» йому не пишемо, щоб не псувати «прийшли всі».
        [left.id, true],
      ]),
    );
    const list = await people(id, gm.cookie, `?session=${s!.id}`);
    expect(list.body.people.map((p: { present: boolean }) => p.present)).toEqual([true, false]);
    // Запланованої сесії так не змінити.
    await db.update(gameSessions).set({ status: 'scheduled' }).where(eq(gameSessions.id, s!.id));
    expect((await put(gm.cookie)).status).toBe(409);
  });

  it('зняти «був» можна, але право оцінити сесію в гравця лишається', async () => {
    const { gm, id, now, pub } = await setup();
    const [s] = await db.select().from(gameSessions).where(eq(gameSessions.gameId, id));
    const startsAt = at(-1);
    await db
      .update(gameSessions)
      .set({ status: 'done', startsAt: new Date(startsAt), doneAt: new Date(), autoDone: true })
      .where(eq(gameSessions.id, s!.id));
    await db.insert(sessionAttendance).values({ sessionId: s!.id, userId: now.id, present: true });
    const sessionSet = async () =>
      (await openRatingSets(db, [id], new Date())).find(
        (r) => r.raterId === now.id && r.sessionId === s!.id,
      );
    expect(await sessionSet()).toMatchObject({ openRateeIds: [gm.id] });
    const put = (present: boolean) =>
      h.call('put', `/api/sessions/${s!.id}/record`, gm.cookie, {
        startsAt,
        durationMinutes: 180,
        attendance: [{ publicId: pub(now), present }],
      });
    expect((await put(false)).status).toBe(200);
    const [row] = await db
      .select()
      .from(sessionAttendance)
      .where(eq(sessionAttendance.sessionId, s!.id));
    expect(row).toMatchObject({ userId: now.id, present: false, ratingKept: true });
    // Майстер бачить «не був», а оцінити гравець усе ще може.
    const list = await people(id, gm.cookie, `?session=${s!.id}`);
    expect(
      list.body.people.find((p: { publicId: string }) => p.publicId === pub(now)).present,
    ).toBe(false);
    expect(await sessionSet()).toMatchObject({ openRateeIds: [gm.id] });
    // Повернути й знову зняти — право так само лишається.
    expect((await put(true)).status).toBe(200);
    expect((await put(false)).status).toBe(200);
    expect(await sessionSet()).toMatchObject({ openRateeIds: [gm.id] });
  });
});
