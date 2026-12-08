import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { SAVED_SEARCHES_MAX, SEARCH_DIGEST_GAMES_MAX, type SavedSearchesDto } from '@nri/shared';
import { createApp } from '../../src/app.js';
import {
  authIdentities,
  availabilitySlots,
  gameApplications,
  gameBans,
  gameMembers,
  games,
  gmBlacklist,
  notificationPrefs,
  notifications,
  savedSearches,
  telegramOutbox,
  users,
} from '../../src/db/schema/index.js';
import { registerJobs } from '../../src/jobs/index.js';
import { getHandler, getRecurring, resetRegistry } from '../../src/jobs/registry.js';
import { createOptionalNotification } from '../../src/notifications/notifications.service.js';
import { enqueueTelegram } from '../../src/notifications/telegram-outbox.js';
import {
  runSearchDigests,
  SEARCH_DIGEST_EVERY_MS,
  SEARCH_DIGEST_JOB,
} from '../../src/saved-searches/search-digest.js';
import { createSavedSearch } from '../../src/saved-searches/saved-searches.service.js';
import { eraseAccount } from '../../src/users/users.service.js';
import { closeDeps, DEADLOCK, failingDb, resetDb, testDeps } from '../helpers.js';
import { bornYearsAgo, harness } from './fixtures.js';

const deps = await testDeps();
const { db, redis } = deps;
const app = createApp(deps);
const { userWithAge, call, createGame, catalogIds } = harness(deps, app);

/** Фільтри збережено опівдні за Києвом; зведення — о 18:00 (16:00 UTC). */
const NOON = Date.parse('2026-11-23T10:00:00.000Z');
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const EVENING = new Date('2026-11-23T16:00:00.000Z');
const days = (n: number, from = EVENING) => new Date(from.getTime() + n * DAY);

const URL = '/api/me/saved-searches';

beforeEach(async () => {
  await redis.flushdb();
  await resetDb(db);
});
afterAll(async () => {
  resetRegistry();
  await redis.flushdb();
  await closeDeps(deps);
});

type User = Awaited<ReturnType<typeof userWithAge>>;

async function save(u: User, body: object = {}): Promise<SavedSearchesDto> {
  const res = await call('post', URL, u.cookie, { name: 'Мій', filters: {}, ...body });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as SavedSearchesDto;
}

async function setup(body: object = { notify: true }) {
  vi.setSystemTime(NOON);
  const gm = await userWithAge(30, 'Gm');
  const player = await userWithAge(30, 'Player');
  if (body) await save(player, body);
  return { gm, player };
}

let titleNo = 0;
/** Гра, опублікована о 13:00 (чи в заданий момент). */
async function publish(
  gm: User,
  patch: Record<string, unknown> = {},
  publishedAt = new Date(NOON + HOUR),
): Promise<number> {
  const id = await createGame(gm.cookie, { title: `Гра ${++titleNo}`, ...patch }, true);
  await db.update(games).set({ publishedAt }).where(eq(games.id, id));
  return id;
}

/** Прогін у момент `now` (годинник теж там: пошук рахує «зараз» сам). */
async function run(now = EVENING, d = deps) {
  vi.setSystemTime(now);
  return runSearchDigests(d, now);
}

const digests = async (userId: number) =>
  (
    await db
      .select()
      .from(notifications)
      .where(eq(notifications.userId, userId))
      .orderBy(notifications.id)
  )
    .filter((n) => n.type === 'search.digest')
    .map((n) => (n.payload.games ?? []).map((g) => g.id));
const rowsOf = (userId: number) =>
  db.select().from(savedSearches).where(eq(savedSearches.userId, userId));
const prefsOf = async (u: User) =>
  (await call('get', '/api/me/notification-prefs', u.cookie)).body as {
    site: Record<string, boolean>;
    telegram: Record<string, boolean>;
  };

describe('категорія «Нові ігри» вимкнена за замовчуванням', () => {
  const OLD = { applications: true, games: true };
  const params = { games: [{ id: 1, title: 'Гра' }] };
  const tryNotify = (userId: number) =>
    db.transaction((tx) =>
      createOptionalNotification(deps, tx, {
        userId,
        type: 'search.digest',
        category: 'discovery',
        params,
        entityType: null,
        entityId: null,
      }),
    );

  it.each([
    ['без рядка', null],
    ['старий рядок без site', { telegram: OLD, reminderOffsets: [60] }],
    ['старий рядок із site', { telegram: OLD, site: { schedule: true }, reminderOffsets: [60] }],
  ])('%s: не створюється на сайті й не ставиться в Telegram', async (_name, row) => {
    const u = await userWithAge(30, 'U');
    await db.insert(authIdentities).values({ userId: u.id, provider: 'telegram', subject: '77' });
    if (row) await db.insert(notificationPrefs).values({ userId: u.id, ...row });
    const prefs = await prefsOf(u);
    expect(prefs.site.discovery).toBe(false);
    expect(prefs.telegram.discovery).toBe(false);
    expect(await tryNotify(u.id)).toBeNull();
    // І сам Telegram, навіть якби сповіщення було.
    await enqueueTelegram(db, [
      { id: 1, userId: u.id, type: 'search.digest', category: 'discovery', payload: params },
    ]);
    expect(await db.select().from(telegramOutbox)).toEqual([]);
  });

  it('старий клієнт зберігає налаштування без discovery — увімкнене лишається', async () => {
    const { player } = await setup();
    const old = {
      telegram: {
        applications: true,
        members: true,
        sessions: true,
        reminders: true,
        games: false,
        ratings: true,
        moderation: true,
        schedule: true,
      },
      site: { schedule: false },
      reminderOffsets: [60],
    };
    const res = await call('put', '/api/me/notification-prefs', player.cookie, old);
    expect(res.status).toBe(200);
    expect(res.body.site).toEqual({
      reminders: true,
      ratings: true,
      schedule: false,
      discovery: true,
      achievements: true,
      replacements: false,
    });
    expect(res.body.telegram).toEqual({
      ...old.telegram,
      discovery: true,
      achievements: false,
      replacements: false,
    });
  });
});

describe('збережені фільтри', () => {
  it('створити, прочитати, перейменувати, змінити, видалити; чужих не видно', async () => {
    const { player, gm } = await setup({});
    const { systemId } = await catalogIds();
    const list = await save(player, {
      name: '  Вихідні ',
      filters: {
        systemIds: [systemId],
        city: ' Львів ',
        dateFrom: '2026-12-01T00:00:00+02:00',
        cursor: 'x',
        limit: 5,
      },
    });
    expect(list).toMatchObject({ max: 5, discovery: { site: false, telegram: false } });
    expect(list.items.map((i) => [i.name, i.notify])).toEqual([
      ['Мій', false],
      ['Вихідні', false],
    ]);
    const item = list.items[1]!;
    expect(item.filters).toMatchObject({
      systemIds: [systemId],
      city: 'Львів',
      dateFrom: '2026-12-01T00:00:00+02:00',
    });
    expect(item.filters).not.toHaveProperty('cursor');
    expect(item.filters).not.toHaveProperty('limit');
    // Збережене — готове тіло пошуку.
    expect((await call('post', '/api/games/search', player.cookie, item.filters!)).status).toBe(
      200,
    );
    const patched = await call('patch', `${URL}/${item.id}`, player.cookie, {
      name: 'Онлайн',
      filters: { format: 'online' },
    });
    expect(patched.status).toBe(200);
    expect(patched.body.items[1]).toMatchObject({ name: 'Онлайн', filters: { format: 'online' } });
    expect(patched.body.items[1].filters).not.toHaveProperty('city');
    for (const r of [
      await call('patch', `${URL}/${item.id}`, gm.cookie, { name: 'X' }),
      await call('delete', `${URL}/${item.id}`, gm.cookie),
      await call('delete', `${URL}/999999`, player.cookie),
    ]) {
      expect(r.status).toBe(404);
    }
    expect((await call('get', URL, gm.cookie)).body.items).toEqual([]);
    const del = await call('delete', `${URL}/${item.id}`, player.cookie);
    expect(del.body.items.map((i: { name: string }) => i.name)).toEqual(['Мій']);
  });

  it('до 5 на людину — і в паралельних запитах', async () => {
    const { player } = await setup({});
    const res = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        call('post', URL, player.cookie, { name: `F${i}`, filters: {} }),
      ),
    );
    expect(res.filter((r) => r.status === 201)).toHaveLength(SAVED_SEARCHES_MAX - 1);
    const refused = res.find((r) => r.status === 409)!;
    expect(refused.body.error.code).toBe('SAVED_SEARCH_LIMIT');
    expect(await rowsOf(player.id)).toHaveLength(SAVED_SEARCHES_MAX);
  });

  it('перевірки: ім’я, фільтр, зайві поля; гостю — 401', async () => {
    const { player } = await setup({});
    for (const body of [
      { name: '', filters: {} },
      { name: 'x'.repeat(61), filters: {} },
      { name: 'X', filters: { kind: 'invalid' } },
      { name: 'X', filters: { unknown: 1 } },
      { name: 'X' },
      { name: 'X', filters: {}, userId: 1 },
    ]) {
      expect((await call('post', URL, player.cookie, body)).status).toBe(400);
    }
    expect((await call('patch', `${URL}/abc`, player.cookie, { name: 'X' })).status).toBe(400);
    expect((await call('get', URL)).status).toBe(401);
    expect((await call('post', URL, undefined, { name: 'X', filters: {} })).status).toBe(401);
  });

  it('фільтр, що вже не проходить перевірки, — без filters, і список не ламається', async () => {
    const { player } = await setup({});
    await db.update(savedSearches).set({ filters: { kind: 'nope' } as never });
    const { body } = await call('get', URL, player.cookie);
    expect(body.items[0]).toMatchObject({ name: 'Мій', filters: null });
  });

  it('notify вмикає категорію на сайті й у Telegram; решта налаштувань — як були', async () => {
    const { player } = await setup({});
    await db.insert(notificationPrefs).values({
      userId: player.id,
      telegram: { games: false },
      site: { schedule: false },
      reminderOffsets: [15],
      quietHoursStart: '22:00',
    });
    const [row] = await rowsOf(player.id);
    const on = await call('patch', `${URL}/${row!.id}`, player.cookie, { notify: true });
    expect(on.body).toMatchObject({
      items: [{ notify: true }],
      discovery: { site: true, telegram: true },
    });
    const prefs = await prefsOf(player);
    expect(prefs.site).toEqual({
      reminders: true,
      ratings: true,
      schedule: false,
      discovery: true,
      achievements: true,
      replacements: false,
    });
    expect(prefs.telegram).toMatchObject({ games: false, sessions: true, discovery: true });
    expect(prefs).toMatchObject({ reminderOffsets: [15], quietHours: { start: '22:00' } });
    // Telegram вимкнено окремо — новий фільтр його не вмикає.
    await db.update(notificationPrefs).set({ telegram: { ...prefs.telegram, discovery: false } });
    expect((await save(player, { notify: true })).discovery).toEqual({
      site: true,
      telegram: false,
    });
  });

  it('видалений під час запиту нічого не пише; стирання прибирає фільтри', async () => {
    const { player } = await setup();
    await eraseAccount(deps, player.id);
    expect(await rowsOf(player.id)).toEqual([]);
    await expect(
      createSavedSearch(deps, player.id, { name: 'late', filters: {} }),
    ).rejects.toMatchObject({ status: 401 });
    expect(await rowsOf(player.id)).toEqual([]);
  });
});

describe('щоденне зведення', () => {
  it('одне сповіщення о 18:00 за поясом людини: новіші першими, з усіх фільтрів без повторів', async () => {
    const { gm, player } = await setup();
    await save(player, { filters: { format: 'online' }, notify: true });
    await save(player, { filters: { format: 'offline' } });
    const a = await publish(gm);
    const b = await publish(gm, {}, new Date(NOON + 2 * HOUR));
    expect(await run(new Date(EVENING.getTime() - 60_000))).toEqual([]);
    expect(await run()).toHaveLength(1);
    expect(await digests(player.id)).toEqual([[b, a]]);
    const [n] = await db.select().from(notifications).where(eq(notifications.userId, player.id));
    expect(n).toMatchObject({ category: 'discovery', eventId: null });
    expect(n!.payload.more).toBeUndefined();
    // Того ж дня — більше нічого, навіть із новою грою.
    const c = await publish(gm, {}, new Date(EVENING.getTime() + HOUR));
    await run(new Date(EVENING.getTime() + 2 * HOUR));
    expect(await digests(player.id)).toHaveLength(1);
    await run(days(1));
    expect(await digests(player.id)).toEqual([[b, a], [c]]);
    // Порожній день — мовчки.
    await run(days(2));
    expect(await digests(player.id)).toHaveLength(2);
  });

  it('виключення (План 59) зберігаються й діють у зведенні «Нові ігри»', async () => {
    const { gm, player } = await setup({});
    const { systemId } = await catalogIds();
    const list = await save(player, {
      filters: { excludeSystemIds: [systemId], otherSystem: 'only', excludePlatform: false },
      notify: true,
    });
    expect(list.items.at(-1)!.filters).toMatchObject({
      excludeSystemIds: [systemId],
      otherSystem: 'only',
    });
    await publish(gm); // система з каталогу — виключена
    const own = await publish(gm, { systemId: null, systemOther: 'Своя' });
    await run();
    expect(await digests(player.id)).toEqual([[own]]);
  });

  it('пояс людини: 18:00 у Нью-Йорку — це 23:00 UTC; пропущений слот — найближчим прогоном', async () => {
    const { gm, player } = await setup();
    await db.update(users).set({ timezone: 'America/New_York' }).where(eq(users.id, player.id));
    const a = await publish(gm);
    await run();
    expect(await digests(player.id)).toEqual([]);
    await run(new Date('2026-11-24T03:30:00.000Z'));
    expect(await digests(player.id)).toEqual([[a]]);
  });

  it('зміна поясу того ж дня не дає другого зведення', async () => {
    const { gm, player } = await setup();
    await publish(gm);
    await run();
    await publish(gm, {}, new Date(EVENING.getTime() + 60_000));
    await db.update(users).set({ timezone: 'Europe/London' }).where(eq(users.id, player.id));
    await run(new Date(EVENING.getTime() + 2 * HOUR));
    expect(await digests(player.id)).toHaveLength(1);
  });

  it('гру, чия публікація ще комітилась під час прогону, не загублено й не повторено', async () => {
    const { gm, player } = await setup();
    await run();
    // Мітка часу — до прогону, рядок з’явився після.
    const a = await publish(gm, {}, new Date(EVENING.getTime() - 10_000));
    await run(days(1));
    await run(days(2));
    expect(await digests(player.id)).toEqual([[a]]);
  });

  it('до 10 ігор; більше — позначка', async () => {
    const { gm, player } = await setup();
    for (let i = 0; i <= SEARCH_DIGEST_GAMES_MAX; i++) await publish(gm);
    await run();
    const [n] = await db.select().from(notifications).where(eq(notifications.userId, player.id));
    expect(n!.payload.games).toHaveLength(SEARCH_DIGEST_GAMES_MAX);
    expect(n!.payload.more).toBe(true);
    await run(days(1));
    expect(await digests(player.id)).toHaveLength(1);
  });

  it('без власних, своїх (учасник, заявник, колишній, забанений), заблокованих майстрів і за віком', async () => {
    const { gm, player } = await setup();
    const blocked = await userWithAge(30, 'Blocked');
    await publish(player);
    await publish(blocked);
    await db.insert(gmBlacklist).values({ gmUserId: player.id, userId: blocked.id });
    const member = await publish(gm);
    const former = await publish(gm);
    const applied = await publish(gm);
    const banned = await publish(gm);
    await publish(gm, { ageRating: '21+' });
    const ok = await publish(gm);
    await db.insert(gameMembers).values([
      { gameId: member, userId: player.id },
      { gameId: former, userId: player.id, leftAt: new Date(), leftReason: 'left' },
    ]);
    await db.insert(gameApplications).values({
      gameId: applied,
      userId: player.id,
      status: 'rejected',
      message: '',
      answers: [],
      questions: [],
      constraints: [],
      warningsAcceptedAt: new Date(),
    } as never);
    await db.insert(gameBans).values({ gameId: banned, userId: player.id });
    await db
      .update(users)
      .set({ birthDate: bornYearsAgo(19) })
      .where(eq(users.id, player.id));
    await run();
    expect(await digests(player.id)).toEqual([[ok]]);
  });

  it('вік рахується на мить зведення; без дати народження — лише ігри без позначки', async () => {
    const { gm, player } = await setup();
    await publish(gm, { ageRating: '16+' });
    const ok = await publish(gm);
    await db.update(users).set({ birthDate: null }).where(eq(users.id, player.id));
    await run();
    expect(await digests(player.id)).toEqual([[ok]]);
  });

  it('умови фільтра ті самі, що в пошуку: календар людини, зникле з каталогу, дати в минулому', async () => {
    const { gm, player } = await setup({});
    await db
      .insert(availabilitySlots)
      .values({ userId: player.id, weekday: 0, startMin: 0, endMin: 1440 });
    await db
      .insert(availabilitySlots)
      .values({ userId: player.id, weekday: 1, startMin: 0, endMin: 1440 });
    const day = async (title: string, weekday: number) => {
      // Кампанія вже триває: найближчі сесії — у горизонті календаря.
      const id = await publish(gm, { title });
      await db
        .update(games)
        .set({
          weekdays: [weekday as never],
          startsAt: new Date(Date.parse('2026-11-23T17:00:00Z') + weekday * DAY),
        })
        .where(eq(games.id, id));
      return id;
    };
    const monday = await day('Пн', 0);
    await day('Чт', 3);
    await save(player, { filters: { calendar: { mode: 'mine' } }, notify: true });
    for (const filters of [
      { systemIds: [999_999] },
      { genreIds: [999_999] },
      { dateFrom: '2026-01-01T00:00:00Z', dateTo: '2026-02-01T00:00:00Z' },
    ]) {
      await save(player, { filters, notify: true });
    }
    // Помічене до збереження не рахується: повертаємо відмітки.
    await db.update(savedSearches).set({ seenUntil: new Date(NOON) });
    await run();
    expect(await digests(player.id)).toEqual([[monday]]);
  });

  it('одне зведення на добу, хоч фільтр видалено й створено знову; його ігри — завтра', async () => {
    const { gm, player } = await setup();
    const a = await publish(gm);
    await run();
    const [row] = await rowsOf(player.id);
    await call('delete', `${URL}/${row!.id}`, player.cookie);
    vi.setSystemTime(EVENING.getTime() + 60_000);
    await save(player, { notify: true });
    const b = await publish(gm, {}, new Date(EVENING.getTime() + 10 * 60_000));
    await run(new Date(EVENING.getTime() + 30 * 60_000));
    expect(await digests(player.id)).toEqual([[a]]);
    await run(days(1));
    expect(await digests(player.id)).toEqual([[a], [b]]);
  });

  it('давніше за 3 доби — не новина', async () => {
    const { gm, player } = await setup();
    await publish(gm);
    const fresh = await publish(gm, {}, days(8));
    await run(days(10));
    expect(await digests(player.id)).toEqual([[fresh]]);
  });

  it('зіпсований фільтр не заважає решті', async () => {
    const { gm, player } = await setup();
    await save(player, { notify: true });
    const [first] = await rowsOf(player.id);
    await db
      .update(savedSearches)
      .set({ filters: { kind: 'nope' } as never })
      .where(eq(savedSearches.id, first!.id));
    const a = await publish(gm);
    await run();
    expect(await digests(player.id)).toEqual([[a]]);
    // Відмітку зсунуто лише зрозумілому.
    const [bad, good] = await rowsOf(player.id);
    expect(bad!.seenUntil).toEqual(first!.seenUntil);
    expect(good!.seenUntil > first!.seenUntil).toBe(true);
  });

  it('увімкнення — лише про ігри після нього; повторне ввімкнення старого не повертає', async () => {
    const { gm, player } = await setup({});
    await publish(gm, {}, new Date(NOON - HOUR));
    const [row] = await rowsOf(player.id);
    const toggle = (notify: boolean) =>
      call('patch', `${URL}/${row!.id}`, player.cookie, { notify });
    vi.setSystemTime(NOON + 2 * HOUR);
    await publish(gm);
    await toggle(true);
    const a = await publish(gm, {}, new Date(NOON + 3 * HOUR));
    await run();
    expect(await digests(player.id)).toEqual([[a]]);
    await toggle(false);
    await publish(gm, {}, days(0.5));
    await run(days(1));
    expect(await digests(player.id)).toHaveLength(1);
    await toggle(true);
    await run(days(2));
    expect(await digests(player.id)).toHaveLength(1);
  });

  it('гра з учорашнього зведення не повертається через інший фільтр, змінений чи новий', async () => {
    const { gm, player } = await setup({ filters: { format: 'online' }, notify: true });
    await publish(gm);
    await run();
    const [row] = await rowsOf(player.id);
    await call('patch', `${URL}/${row!.id}`, player.cookie, { filters: {} });
    await save(player, { notify: true });
    await run(days(1));
    expect(await digests(player.id)).toHaveLength(1);
  });

  it('категорію вимкнено: мовчки, а відмітка зсувається — пізніше старого не буде', async () => {
    const { gm, player } = await setup();
    await publish(gm);
    const set = (discovery: boolean) =>
      db
        .update(notificationPrefs)
        .set({ site: { schedule: true, discovery } })
        .where(eq(notificationPrefs.userId, player.id));
    await set(false);
    await run();
    await set(true);
    await run(days(1));
    expect(await digests(player.id)).toEqual([]);
    const b = await publish(gm, {}, days(1.5));
    await run(days(2));
    expect(await digests(player.id)).toEqual([[b]]);
  });

  it('Telegram — лише з увімкненою там категорією', async () => {
    const { gm, player } = await setup();
    await db
      .insert(authIdentities)
      .values({ userId: player.id, provider: 'telegram', subject: '5' });
    const a = await publish(gm);
    await run();
    const sent = await db.select().from(telegramOutbox);
    expect(sent.map((r) => [r.kind, r.params.games?.map((g) => g.id)])).toEqual([
      ['search.digest', [a]],
    ]);
    await db
      .update(notificationPrefs)
      .set({ telegram: sql`json_set(telegram, '$.discovery', false)` });
    await publish(gm, {}, days(0.5));
    await run(days(1));
    expect(await digests(player.id)).toHaveLength(2);
    expect(await db.select().from(telegramOutbox)).toHaveLength(1);
  });

  it('забаненому й видаленому — ні', async () => {
    const { gm, player } = await setup();
    await publish(gm);
    for (const patch of [{ isBanned: true }, { isBanned: false, status: 'deleted' as const }]) {
      await db.update(users).set(patch).where(eq(users.id, player.id));
      await run();
    }
    expect(await digests(player.id)).toEqual([]);
    expect((await rowsOf(player.id))[0]!.digestedAt).toBeNull();
  });

  it('паралельні прогони — одне сповіщення; зміна фільтра під час пошуку — наступним прогоном', async () => {
    const { gm, player } = await setup();
    const a = await publish(gm);
    vi.setSystemTime(EVENING);
    await Promise.all([runSearchDigests(deps, EVENING), runSearchDigests(deps, EVENING)]);
    expect(await digests(player.id)).toEqual([[a]]);

    const b = await publish(gm, {}, days(0.5));
    let first = true;
    const racing = new Proxy(db, {
      get(target, prop) {
        if (prop === 'transaction' && first) {
          return async (fn: never) => {
            first = false;
            await target.update(savedSearches).set({ filters: { format: 'online' } as never });
            return target.transaction(fn);
          };
        }
        const v = Reflect.get(target, prop) as unknown;
        return typeof v === 'function' ? (v as (...x: never[]) => unknown).bind(target) : v;
      },
    });
    expect(await run(days(1), { ...deps, db: racing })).toEqual([]);
    await run(new Date(days(1).getTime() + 900_000));
    expect(await digests(player.id)).toEqual([[a], [b]]);
  });

  it('тимчасовий збій — повтор того ж дня; постійний — завтра, з тими самими іграми', async () => {
    const { gm, player } = await setup();
    const a = await publish(gm);
    await expect(run(EVENING, { ...deps, db: failingDb(db, DEADLOCK, 1) })).rejects.toThrow();
    expect((await rowsOf(player.id))[0]!.digestedAt).toBeNull();
    await run(EVENING, { ...deps, db: failingDb(db, new Error('bad'), 1) });
    await run(new Date(EVENING.getTime() + 900_000));
    expect(await digests(player.id)).toEqual([]);
    await run(days(1));
    expect(await digests(player.id)).toEqual([[a]]);
  });

  it('обмеження за прогін: решта — наступним', async () => {
    const { gm, player } = await setup();
    const other = await userWithAge(30, 'Other');
    await save(other, { notify: true });
    await publish(gm);
    vi.setSystemTime(EVENING);
    expect(await runSearchDigests(deps, EVENING, 1)).toHaveLength(1);
    expect(await runSearchDigests(deps, EVENING, 1)).toHaveLength(1);
    expect(await runSearchDigests(deps, EVENING, 1)).toHaveLength(0);
    for (const u of [player, other]) expect(await digests(u.id)).toHaveLength(1);
  });

  it('задача зареєстрована', () => {
    registerJobs();
    expect(getHandler(SEARCH_DIGEST_JOB)).toBeDefined();
    expect(getRecurring(SEARCH_DIGEST_JOB)).toEqual({ everyMs: SEARCH_DIGEST_EVERY_MS });
  });
});
