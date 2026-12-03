import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { expandOccurrences, SEARCH_GMS_PAGE, type SearchGmsDto } from '@nri/shared';
import { createApp } from '../../src/app.js';
import {
  availabilitySlots,
  games,
  gmBlacklist,
  notifications,
  publishedRatings,
  savedSearches,
  users,
} from '../../src/db/schema/index.js';
import { runSearchDigests } from '../../src/saved-searches/search-digest.js';
import { deleteAccount } from '../../src/users/users.service.js';
import { closeDeps, createUser, resetDb, testDeps } from '../helpers.js';
import { TEST_NOW } from '../test-now.js';
import { bornYearsAgo, harness } from './fixtures.js';

// Справжня функція, але з лічильником викликів (межа роботи фільтра в пам'яті).
vi.mock('@nri/shared', async (orig) => {
  const real = await orig<typeof import('@nri/shared')>();
  return { ...real, expandOccurrences: vi.fn(real.expandOccurrences) };
});

const deps = await testDeps();
const { db, redis } = deps;
const app = createApp(deps);
const { userWithAge, call, catalogIds } = harness(deps, app);

const DAY = 86_400_000;

beforeEach(async () => {
  await redis.flushdb();
  await resetDb(db);
});
afterEach(() => {
  vi.setSystemTime(TEST_NOW);
});
afterAll(async () => {
  await redis.flushdb();
  await closeDeps(deps);
});

type Gm = { id: number; publicId: string };
const gmOf = (nickname: string): Promise<Gm> => createUser(db, { nickname });

async function insertGames(
  gm: Gm,
  n = 1,
  patch: Partial<typeof games.$inferInsert> = {},
): Promise<number[]> {
  const ids = await catalogIds();
  const row = {
    gmUserId: gm.id,
    title: 'Гра',
    description: '',
    ...ids,
    format: 'online',
    kind: 'campaign',
    startsAt: new Date(Date.now() + 30 * DAY),
    durationMinutes: 240,
    recurrence: 'none',
    weekdays: [],
    timezone: 'Europe/Kyiv',
    minPlayers: 1,
    maxPlayers: 5,
    status: 'recruiting',
    publishedAt: new Date(),
    ...patch,
  } satisfies typeof games.$inferInsert;
  const r = await db
    .insert(games)
    .values(Array.from({ length: n }, () => row))
    .$returningId();
  return r.map((x) => x.id);
}

const searchIds = async (filters: object, cookie?: string): Promise<number[]> => {
  const res = await call('post', '/api/games/search', cookie, { sort: 'newest', ...filters });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return (res.body.items as { id: number }[]).map((i) => i.id).sort((a, b) => a - b);
};
async function gms(body: object = {}, cookie?: string): Promise<SearchGmsDto> {
  const res = await call('post', '/api/games/search/gms', cookie, body);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body as SearchGmsDto;
}
const names = (d: SearchGmsDto) => d.items.map((i) => i.nickname);
async function allPages(body: object, cookie?: string): Promise<string[][]> {
  const pages: string[][] = [];
  let cursor: string | null = null;
  do {
    const d: SearchGmsDto = await gms({ ...body, ...(cursor ? { cursor } : {}) }, cookie);
    pages.push(names(d));
    cursor = d.nextCursor;
  } while (cursor && pages.length < 20);
  return pages;
}

describe('POST /api/games/search — gmPublicIds', () => {
  it('лише ігри вибраних майстрів; разом з іншими фільтрами; порожній список — без фільтра', async () => {
    const [a, b, c] = [await gmOf('A'), await gmOf('B'), await gmOf('C')];
    const [a1] = await insertGames(a);
    const [a2] = await insertGames(a, 1, { priceUah: 100 });
    const [b1] = await insertGames(b);
    await insertGames(c);
    expect(await searchIds({ gmPublicIds: [a.publicId, a.publicId] })).toEqual([a1, a2]);
    expect(await searchIds({ gmPublicIds: [a.publicId, b.publicId] })).toEqual([a1, a2, b1]);
    expect(await searchIds({ gmPublicIds: [a.publicId], priceMode: 'free' })).toEqual([a1]);
    expect(await searchIds({ gmPublicIds: [] })).toHaveLength(4);
    const page = await call('post', '/api/games/search', undefined, {
      gmPublicIds: [a.publicId],
      limit: 1,
    });
    expect(page.body.nextCursor).toEqual(expect.any(String));
    // Курсор лишається дійсним і без фільтра (прив'язаний лише до сортування).
    const next = await call('post', '/api/games/search', undefined, {
      cursor: page.body.nextCursor,
    });
    expect(next.status).toBe(200);
  });

  it('excludeGmPublicIds ховає ігри майстрів без блокування; разом із «лише»', async () => {
    const [a, b, c] = [await gmOf('A'), await gmOf('B'), await gmOf('C')];
    const [a1] = await insertGames(a);
    const [b1] = await insertGames(b);
    const [c1] = await insertGames(c);
    expect(await searchIds({ excludeGmPublicIds: [a.publicId] })).toEqual([b1, c1]);
    expect(await searchIds({ excludeGmPublicIds: [a.publicId, b.publicId] })).toEqual([c1]);
    expect(
      await searchIds({ gmPublicIds: [a.publicId, b.publicId], excludeGmPublicIds: [b.publicId] }),
    ).toEqual([a1]);
  });

  it('невідомий, видалений, забанений, заблокований глядачем — без збігів і без помилки', async () => {
    const player = await userWithAge(30, 'Player');
    const [gone, banned, blocked, pending] = [
      await gmOf('Gone'),
      await gmOf('Banned'),
      await gmOf('Blocked'),
      await gmOf('Pending'),
    ];
    for (const g of [gone, banned, blocked, pending]) await insertGames(g);
    await db.update(users).set({ status: 'deleted' }).where(eq(users.id, gone.id));
    await db.update(users).set({ isBanned: true }).where(eq(users.id, banned.id));
    await db.update(users).set({ status: 'pending' }).where(eq(users.id, pending.id));
    await db.insert(gmBlacklist).values({ gmUserId: player.id, userId: blocked.id });
    const all = [gone, banned, blocked, pending].map((g) => g.publicId);
    expect(await searchIds({ gmPublicIds: [...all, 'nosuchid00'] }, player.cookie)).toEqual([]);
    expect(await gms({}, player.cookie)).toEqual({ items: [], nextCursor: null });
    expect(names(await gms())).toEqual(['Blocked']);
  });

  it('без ігор, недоступних за віком: фільтр майстра — детальний', async () => {
    const gm = await gmOf('A');
    const [free] = await insertGames(gm);
    const [adult] = await insertGames(gm, 1, { ageRating: '18+' });
    const grown = await userWithAge(30, 'P');
    expect(await searchIds({})).toEqual([free, adult]);
    expect(await searchIds({ gmPublicIds: [gm.publicId] })).toEqual([free]);
    expect(await searchIds({ gmPublicIds: [gm.publicId] }, grown.cookie)).toEqual([free, adult]);
  });

  it('понад 10 різних, не рядки й порожні — 400', async () => {
    const many = Array.from({ length: 11 }, (_, i) => `gm${i}`);
    for (const gmPublicIds of [many, [1], [''], 'abc']) {
      const res = await call('post', '/api/games/search', undefined, { gmPublicIds });
      expect(res.status, JSON.stringify(gmPublicIds)).toBe(400);
    }
    expect(await searchIds({ gmPublicIds: [...many.slice(1), ...many.slice(1)] })).toEqual([]);
  });

  it('збережений фільтр і щоденне зведення — лише ігри вибраного майстра', async () => {
    const noon = Date.parse('2026-11-23T10:00:00.000Z');
    vi.setSystemTime(noon);
    const player = await userWithAge(30, 'Player');
    const [a, b] = [await gmOf('A'), await gmOf('B')];
    const res = await call('post', '/api/me/saved-searches', player.cookie, {
      name: 'Майстер A',
      filters: { gmPublicIds: [a.publicId, a.publicId] },
      notify: true,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.items[0].filters.gmPublicIds).toEqual([a.publicId]);
    const at = { publishedAt: new Date(noon + 3_600_000) };
    const [mine] = await insertGames(a, 1, at);
    await insertGames(b, 1, at);
    const evening = new Date('2026-11-23T16:00:00.000Z');
    vi.setSystemTime(evening);
    await runSearchDigests(deps, evening);
    const [n] = await db.select().from(notifications).where(eq(notifications.userId, player.id));
    expect(n!.payload.games!.map((g) => g.id)).toEqual([mine]);

    // Майстер зник: фільтр лишається, зведення мовчить.
    await deleteAccount(deps, a.id);
    vi.setSystemTime(new Date(evening.getTime() + DAY));
    await runSearchDigests(deps, new Date(evening.getTime() + DAY));
    const after = await db.select().from(notifications).where(eq(notifications.userId, player.id));
    expect(after.filter((x) => x.type === 'search.digest')).toHaveLength(1);
    expect(await db.select().from(savedSearches)).toHaveLength(1);
  });
});

describe('POST /api/games/search/gms', () => {
  it('майстри з відкритими іграми: нік, аватар, рейтинг, кількість; гість — теж', async () => {
    const a = await gmOf('Андрій');
    const b = await gmOf('Богдан');
    await gmOf('Без ігор');
    await insertGames(a, 2);
    await insertGames(b);
    await insertGames(b, 1, { status: 'draft', publishedAt: null });
    await insertGames(b, 1, { status: 'finished' });
    await insertGames(b, 1, { deadAt: new Date() });
    await insertGames(b, 1, { status: 'started' });
    await db.insert(publishedRatings).values([
      rating(a, 4.46, 5),
      rating(b, 5, 4), // замало одиниць
    ]);
    await db.update(users).set({ avatarUrl: 'https://e.test/a.png' }).where(eq(users.id, a.id));
    expect(await gms()).toEqual({
      items: [
        {
          publicId: a.publicId,
          nickname: 'Андрій',
          avatarUrl: 'https://e.test/a.png',
          rating: 4.5,
          games: 2,
        },
        { publicId: b.publicId, nickname: 'Богдан', avatarUrl: null, rating: null, games: 1 },
      ],
      nextCursor: null,
    });
  });

  it('кількість збігається з пошуком за тим самим фільтром і майстром', async () => {
    const [a, b, c] = [await gmOf('A'), await gmOf('B'), await gmOf('C')];
    await insertGames(a, 2, { priceUah: 100 });
    await insertGames(a, 1);
    await insertGames(b, 1, { priceUah: 500 });
    await insertGames(c, 1, { ageRating: '18+' });
    const teen = await userWithAge(17, 'Teen');
    const grown = await userWithAge(30, 'Grown');
    for (const cookie of [undefined, teen.cookie, grown.cookie]) {
      for (const filters of [{}, { priceMode: 'paid' }, { priceMax: 200 }, { ageRatings: ['18+'] }])
        for (const gm of [a, b, c]) {
          const d = await gms({ filters }, cookie);
          const found = await searchIds({ ...filters, gmPublicIds: [gm.publicId] }, cookie);
          const listed = d.items.find((i) => i.publicId === gm.publicId)?.games ?? 0;
          expect(listed, JSON.stringify(filters)).toBe(found.length);
        }
    }
    // Гра 18+ для гостя майстра не відкриває, хоч у пошуку без фільтрів є її назва.
    expect(names(await gms())).toEqual(['A', 'B']);
    expect(names(await gms({}, grown.cookie))).toEqual(['A', 'B', 'C']);
  });

  it('вибрані майстри, сортування й сторінка з фільтрів список не звужують', async () => {
    const [a, b] = [await gmOf('A'), await gmOf('B')];
    await insertGames(a);
    await insertGames(b);
    const filters = { gmPublicIds: [a.publicId], sort: 'gm_rating', cursor: 'x', limit: 1 };
    expect(names(await gms({ filters }))).toEqual(['A', 'B']);
  });

  it('publicIds — лише ці майстри (підписи вибраних); зниклих немає', async () => {
    const [a, b, gone] = [await gmOf('A'), await gmOf('B'), await gmOf('Gone')];
    for (const g of [a, b, gone]) await insertGames(g);
    await deleteAccount(deps, gone.id);
    const d = await gms({ publicIds: [b.publicId, gone.publicId, 'nosuchid00'] });
    expect(names(d)).toEqual(['B']);
    expect(names(await gms({ publicIds: [] }))).toEqual([]);
  });

  it('publicIds: майстер без ігор за фільтрами лишається з games: 0; зниклі — ні', async () => {
    const player = await userWithAge(30, 'Player');
    const [few, adult, idle] = [await gmOf('A few'), await gmOf('B adult'), await gmOf('C idle')];
    const [banned, blocked] = [await gmOf('D banned'), await gmOf('E blocked')];
    await insertGames(few, 1);
    await insertGames(few, 1, { priceUah: 100 });
    await insertGames(adult, 1, { ageRating: '18+' });
    for (const g of [banned, blocked]) await insertGames(g);
    await db.update(users).set({ isBanned: true }).where(eq(users.id, banned.id));
    await db.insert(gmBlacklist).values({ gmUserId: player.id, userId: blocked.id });
    const publicIds = [few, adult, idle, banned, blocked].map((g) => g.publicId);
    const counts = async (filters: object, cookie?: string) =>
      (await gms({ filters, publicIds }, cookie)).items.map((i) => [i.nickname, i.games]);
    expect(await counts({}, player.cookie)).toEqual([
      ['A few', 2],
      ['B adult', 1],
      ['C idle', 0],
    ]);
    // Блокування — лише для того, хто заблокував; гостю гра 18+ не рахується.
    expect(await counts({ priceMode: 'paid' })).toEqual([
      ['A few', 1],
      ['B adult', 0],
      ['C idle', 0],
      ['E blocked', 0],
    ]);
    // Фільтр у пам'яті: жодної гри у вікні.
    const none = {
      dateFrom: new Date(Date.now() + DAY).toISOString(),
      dateTo: new Date(Date.now() + 2 * DAY).toISOString(),
    };
    expect((await counts(none)).map(([, n]) => n)).toEqual([0, 0, 0, 0]);
    expect((await gms({ publicIds })).nextCursor).toBeNull();
  });

  it('пошук за ніком: частина, без регістру; %, _ і \\ — буквально', async () => {
    for (const n of ['Майстер Олег', 'олегович', 'Ivan_1', 'Ivan21', '100%', 'a\\b'])
      await insertGames(await gmOf(n));
    expect(names(await gms({ q: ' ОЛЕГ ' })).sort()).toEqual(['Майстер Олег', 'олегович'].sort());
    expect(names(await gms({ q: 'ivan_' }))).toEqual(['Ivan_1']);
    expect(names(await gms({ q: '%' }))).toEqual(['100%']);
    expect(names(await gms({ q: '\\' }))).toEqual(['a\\b']);
    expect(names(await gms({ q: '  ' }))).toHaveLength(6);
  });

  it('сторінки по 20 за ніком: без повторів; зникнення останнього майстра не ламає курсор', async () => {
    const list: Gm[] = [];
    for (let i = 0; i < 45; i++) {
      const g = await gmOf(`${i % 2 ? 'gm' : 'GM'} ${String(i).padStart(2, '0')}`);
      list.push(g);
      await insertGames(g);
    }
    const pages = await allPages({});
    expect(pages.map((p) => p.length)).toEqual([SEARCH_GMS_PAGE, SEARCH_GMS_PAGE, 5]);
    expect(new Set(pages.flat()).size).toBe(45);
    const first = await gms();
    await db.delete(games).where(eq(games.gmUserId, list[19]!.id));
    const second = await gms({ cursor: first.nextCursor });
    expect(names(second)).toEqual(pages[1]);
  });

  it('фільтр дат (у пам’яті): точна кількість, кандидати без збігів не займають сторінку', async () => {
    const from = new Date(Date.now() + 10 * DAY);
    const to = new Date(Date.now() + 12 * DAY);
    const filters = { dateFrom: from.toISOString(), dateTo: to.toISOString() };
    const inside = { startsAt: new Date(Date.now() + 11 * DAY) };
    // Щотижнева з початком раніше вікна: SQL пропускає, сесії у вікні немає.
    const weekday = (new Date(Date.now() + 14 * DAY).getUTCDay() + 6) % 7;
    const miss = {
      startsAt: new Date(Date.now() + 7 * DAY),
      recurrence: 'weekly' as const,
      weekdays: [weekday as 0],
    };
    for (let i = 0; i < 25; i++) {
      const no = await gmOf(`a-miss ${String(i).padStart(2, '0')}`);
      await insertGames(no, 1, miss);
      const yes = await gmOf(`b-hit ${String(i).padStart(2, '0')}`);
      await insertGames(yes, 2, inside);
      await insertGames(yes, 1, miss);
    }
    const first = await gms({ filters });
    expect(first.items).toHaveLength(SEARCH_GMS_PAGE);
    expect(first.items.every((i) => i.games === 2)).toBe(true);
    const pages = await allPages({ filters });
    expect(pages.map((p) => p.length)).toEqual([20, 5]);
    expect(await searchIds({ ...filters, gmPublicIds: [first.items[0]!.publicId] })).toHaveLength(
      2,
    );
  });

  it('фільтр у пам’яті: майстри після заповненої сторінки не переглядаються', async () => {
    for (let i = 0; i < 60; i++)
      await insertGames(await gmOf(`gm ${String(i).padStart(2, '0')}`), 3, {
        recurrence: 'weekly',
        weekdays: [0, 1, 2, 3, 4, 5, 6],
      });
    const expand = vi.mocked(expandOccurrences);
    expand.mockClear();
    const d = await gms({ filters: { dateFrom: new Date(Date.now() + DAY).toISOString() } });
    expect(d.items).toHaveLength(SEARCH_GMS_PAGE);
    expect(d.nextCursor).not.toBeNull();
    // 20 майстрів по 3 гри й перша придатна гра наступного; кожна — до першої сесії у вікні.
    expect(expand).toHaveBeenCalledTimes(SEARCH_GMS_PAGE * 3 + 1);
    for (const r of expand.mock.results) expect(r.value).toHaveLength(1);
  });

  it('фільтр у пам’яті: перегляд обмежено за іграми — коротка сторінка з курсором, без втрат', async () => {
    const filters = { dateFrom: new Date(Date.now() + DAY).toISOString() };
    for (const n of ['a', 'b', 'c']) await insertGames(await gmOf(n), 600);
    expect(await allPages({ filters })).toEqual([['a'], ['b'], ['c']]);
    expect((await gms({ filters })).items[0]!.games).toBe(600);
  });

  it('кількість збігається з пошуком: календар «мій» і власний, зі збігами', async () => {
    const player = await userWithAge(30, 'P');
    const slots = [{ weekday: 1, startMin: 18 * 60, endMin: 23 * 60 + 30 }];
    await db.insert(availabilitySlots).values(slots.map((s) => ({ userId: player.id, ...s })));
    // Вівторок 01.12.2026, 19:00 за Києвом.
    const tue = { startsAt: new Date('2026-12-01T17:00:00Z'), recurrence: 'weekly' as const };
    const [a, b, c] = [await gmOf('A'), await gmOf('B'), await gmOf('C')];
    await insertGames(a, 2, { ...tue, weekdays: [1] });
    await insertGames(a, 1, { ...tue, weekdays: [1, 3] });
    await insertGames(b, 1, { ...tue, weekdays: [1, 3] });
    await insertGames(c, 1, {
      ...tue,
      startsAt: new Date('2026-12-02T17:00:00Z'),
      weekdays: [2],
    });
    const custom = {
      mode: 'custom',
      availability: { timezone: 'Europe/Kyiv', slots, busyDates: [] },
    };
    const cases = [
      [{ mode: 'mine' }, player.cookie, { A: 2 }],
      [{ mode: 'mine', includePartial: true }, player.cookie, { A: 3, B: 1 }],
      [custom, undefined, { A: 2 }],
      [{ ...custom, includePartial: true }, player.cookie, { A: 3, B: 1 }],
    ] as const;
    for (const [calendar, cookie, expected] of cases) {
      const filters = { calendar };
      const d = await gms({ filters }, cookie);
      expect(Object.fromEntries(d.items.map((i) => [i.nickname, i.games]))).toEqual(expected);
      for (const gm of [a, b, c]) {
        const found = await searchIds({ ...filters, gmPublicIds: [gm.publicId] }, cookie);
        expect(d.items.find((i) => i.publicId === gm.publicId)?.games ?? 0).toBe(found.length);
      }
    }
  });

  it('власна гра, яку майстер уже не проходить за віком, рахується йому, як у пошуку', async () => {
    const gm = await userWithAge(30, 'Gm');
    const [own] = await insertGames(gm, 1, { ageRating: '18+' });
    await db
      .update(users)
      .set({ birthDate: bornYearsAgo(16) })
      .where(eq(users.id, gm.id));
    const teen = await userWithAge(16, 'Teen');
    expect(await searchIds({ gmPublicIds: [gm.publicId] }, gm.cookie)).toEqual([own]);
    expect((await gms({}, gm.cookie)).items).toMatchObject([{ nickname: 'Gm', games: 1 }]);
    expect((await gms({}, teen.cookie)).items).toEqual([]);
  });

  it('календар «мій»: гість — 401; без вільного часу — нікого', async () => {
    const gm = await gmOf('A');
    await insertGames(gm);
    const mine = await call('post', '/api/games/search/gms', undefined, {
      filters: { calendar: { mode: 'mine' } },
    });
    expect(mine.status).toBe(401);
    const player = await userWithAge(30, 'P');
    const ok = await gms({ filters: { calendar: { mode: 'mine' } } }, player.cookie);
    expect(ok.items).toEqual([]);
  });

  it('кривий курсор чи невідоме поле — 400', async () => {
    for (const body of [{ cursor: '!!' }, { cursor: '' }, { x: 1 }, { filters: { x: 1 } }]) {
      const res = await call('post', '/api/games/search/gms', undefined, body);
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
  });
});

function rating(gm: Gm, overall: number, units: number): typeof publishedRatings.$inferInsert {
  return {
    userId: gm.id,
    role: 'gm',
    overall,
    overallUnits: units,
    units,
    criteria: {},
    lastRatingId: 1,
    publishedAt: new Date(),
  };
}
