import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { eq } from 'drizzle-orm';
import type { GameFeedItemInput } from '@nri/shared';
import { createApp, type AppDeps } from '../../src/app.js';
import {
  externalGames,
  gameSystems,
  games,
  partnerFeeds,
  partners,
  partnerships,
  users,
} from '../../src/db/schema/index.js';
import {
  createFeedFetcher,
  FeedPullError,
  pullPartnerFeeds,
} from '../../src/partners/game-exchange.service.js';
import { todayKyiv } from '../../src/partners/partners.service.js';
import { closeDeps, resetDb, testDeps } from '../helpers.js';
import { harness } from '../games/fixtures.js';

// Зразок тексту, який перевірка текстів блокує (як у тестах text-alerts).
const BAD = 'Почему только сейчас';
const FEED_URL = 'https://partner.example/feed.json';
const DAY = 86_400_000;
const day = (offset: number) => todayKyiv(new Date(Date.now() + offset * DAY));
const inDays = (n: number) => new Date(Date.now() + n * DAY).toISOString();

let nextFeed: () => Promise<unknown>;
const fetched: string[] = [];
const base = await testDeps();
const deps: AppDeps = {
  ...base,
  feedFetcher: async (url) => {
    fetched.push(url.href);
    return nextFeed();
  },
};
const { db, redis } = deps;
const app = createApp(deps);
const { userWithAge, call, createGame } = harness(deps, app);

beforeEach(async () => {
  await redis.flushdb();
  await resetDb(db);
  fetched.length = 0;
  nextFeed = async () => feed([]);
});
afterAll(async () => {
  await redis.flushdb();
  await closeDeps(deps);
});

function item(patch: Partial<GameFeedItemInput> = {}): GameFeedItemInput {
  return {
    id: 'g1',
    url: 'https://partner.example/games/1',
    title: 'Підземелля дракона',
    system: 'Інша',
    format: 'online',
    city: null,
    platform: 'Discord',
    startsAt: inDays(3),
    seats: { free: 2, total: 5 },
    language: 'uk',
    ageRating: 'none',
    priceUah: 0,
    gm: 'Майстер',
    description: 'Пригода для новачків',
    ...patch,
  };
}

function feed(items: unknown[]) {
  return {
    format: 'nri-games-feed',
    version: 1,
    source: { name: 'Партнер', url: 'https://partner.example' },
    generatedAt: new Date().toISOString(),
    items,
  };
}

async function admin() {
  const u = await userWithAge(30, 'xadmin');
  await db.update(users).set({ role: 'admin' }).where(eq(users.id, u.id));
  return u;
}

async function partner(types: string[] = ['game_exchange']) {
  const [p] = await db
    .insert(partners)
    .values({ name: 'Ігровий сайт', kind: 'other' })
    .$returningId();
  for (const type of types)
    await db
      .insert(partnerships)
      .values({ partnerId: p!.id, type, status: 'active', startsOn: day(-1) });
  return p!.id;
}

const settings = (cookie: string, id: number, body: object) =>
  call('put', `/api/admin/partners/${id}/feed`, cookie, body);

describe('our feed', () => {
  it('only recruiting games with the GM consent; key from the admin; CORS; pulls counted', async () => {
    const a = await admin();
    const gm = await userWithAge(30, 'xgm');
    const shared = await createGame(gm.cookie, { showOnPartners: true }, true);
    await createGame(gm.cookie, {}, true); // без згоди
    await createGame(gm.cookie, { showOnPartners: true }); // чернетка
    await createGame(gm.cookie, { showOnPartners: true, unlisted: true }, true);
    const adult = await createGame(gm.cookie, { showOnPartners: true }, true);
    await db.update(games).set({ ageRating: '18+' }).where(eq(games.id, adult));

    const id = await partner();
    const s = await settings(a.cookie, id, {
      importUrl: null,
      importEnabled: false,
      exportEnabled: true,
    });
    expect(s.status).toBe(200);
    const key = s.body.exportKey as string;
    expect(key).toMatch(/^[0-9a-f]{32}$/);

    const r = await request(app).get(`/api/exchange/${key}/games.json`);
    expect(r.status).toBe(200);
    expect(r.headers['access-control-allow-origin']).toBe('*');
    expect(r.headers['set-cookie']).toBeUndefined();
    expect(r.body).toMatchObject({ format: 'nri-games-feed', version: 1 });
    expect(r.body.items.map((g: { id: string }) => g.id)).toEqual([String(shared)]);
    const g = r.body.items[0];
    expect(g.url).toMatch(new RegExp(`/games/${shared}\\?utm_source=exchange$`));
    expect(g).toMatchObject({ format: 'online', priceUah: 0, gm: 'xgm', seats: { total: 5 } });
    expect(JSON.stringify(g)).not.toContain('вул. Таємна');

    expect((await request(app).get(`/api/exchange/${'0'.repeat(32)}/games.json`)).status).toBe(404);
    const stats = await call('get', `/api/admin/partners/${id}/feed`, a.cookie);
    expect(stats.body.stats.pulls).toBe(1);

    // Нова пара ключа — старий не діє; вимкнений експорт — 404.
    const rotated = await call('post', `/api/admin/partners/${id}/feed/key`, a.cookie);
    expect(rotated.body.exportKey).not.toBe(key);
    expect((await request(app).get(`/api/exchange/${key}/games.json`)).status).toBe(404);
    await settings(a.cookie, id, { importUrl: null, importEnabled: false, exportEnabled: false });
    expect(
      (await request(app).get(`/api/exchange/${rotated.body.exportKey}/games.json`)).status,
    ).toBe(404);
  });

  it('no live partnership — no feed', async () => {
    const a = await admin();
    const id = await partner([]);
    const s = await settings(a.cookie, id, {
      importUrl: null,
      importEnabled: false,
      exportEnabled: true,
    });
    expect(s.body.live).toBe(false);
    expect((await request(app).get(`/api/exchange/${s.body.exportKey}/games.json`)).status).toBe(
      404,
    );
  });

  it('the consent is a GM-only field and a copy does not keep it', async () => {
    const gm = await userWithAge(30, 'xgm2');
    const other = await userWithAge(30, 'xpl');
    const id = await createGame(gm.cookie, { showOnPartners: true }, true);
    expect((await call('get', `/api/games/${id}`, gm.cookie)).body.showOnPartners).toBe(true);
    expect((await call('get', `/api/games/${id}`, other.cookie)).body.showOnPartners).toBe(
      undefined,
    );
    const copy = await call('post', `/api/games/${id}/clone`, gm.cookie);
    expect(copy.body.showOnPartners).toBe(false);
    const off = await call('patch', `/api/games/${id}`, gm.cookie, { showOnPartners: false });
    expect(off.body.showOnPartners).toBe(false);
  });

  it('only admins manage the exchange', async () => {
    const u = await userWithAge(30, 'xuser');
    const id = await partner();
    expect((await call('get', `/api/admin/partners/${id}/feed`, u.cookie)).status).toBe(403);
  });
});

describe('our feed — listed games only', () => {
  it('no dead, past one-shot or full games (full only with «show when full»)', async () => {
    const a = await admin();
    const gm = await userWithAge(30, 'xgm3');
    const ok = await createGame(gm.cookie, { showOnPartners: true }, true);
    const dead = await createGame(gm.cookie, { showOnPartners: true }, true);
    const past = await createGame(
      gm.cookie,
      { showOnPartners: true, kind: 'oneshot', recurrence: 'none', weekdays: [] },
      true,
    );
    await db
      .update(games)
      .set({ startsAt: new Date(Date.now() - DAY) })
      .where(eq(games.id, past));
    const full = await createGame(gm.cookie, { showOnPartners: true }, true);
    await db.update(games).set({ maxPlayers: 0 }).where(eq(games.id, full));
    const fullShown = await createGame(
      gm.cookie,
      { showOnPartners: true, showWhenFull: true },
      true,
    );
    await db.update(games).set({ maxPlayers: 0 }).where(eq(games.id, fullShown));
    // «Мертвою» позначаємо наприкінці: інакше нові ігри майстра не створити.
    await db.update(games).set({ deadAt: new Date() }).where(eq(games.id, dead));
    const id = await partner();
    const s = await settings(a.cookie, id, {
      importUrl: null,
      importEnabled: false,
      exportEnabled: true,
    });
    const r = await request(app).get(`/api/exchange/${s.body.exportKey}/games.json`);
    expect(r.body.items.map((g: { id: string }) => Number(g.id)).sort()).toEqual(
      [ok, fullShown].sort(),
    );
  });
});

describe('feed address checks', () => {
  it('the fetcher refuses ports, credentials and internal names before any request', async () => {
    const fetch = createFeedFetcher({
      resolve: async () => {
        throw new Error('must not resolve');
      },
    });
    for (const [u, code] of [
      ['https://partner.example:6379/feed.json', 'invalid_url'],
      ['https://user:pw@partner.example/feed.json', 'invalid_url'],
      ['https://svc.internal/feed.json', 'blocked_address'],
      ['https://127.0.0.1/feed.json', 'blocked_address'],
    ] as const) {
      await expect(fetch(new URL(u))).rejects.toMatchObject({ code });
    }
  });

  it('the admin cannot save such an address', async () => {
    const a = await admin();
    const id = await partner();
    const r = await settings(a.cookie, id, {
      importUrl: 'https://partner.example:8443/feed.json',
      importEnabled: true,
      exportEnabled: false,
    });
    expect(r.status).toBe(400);
  });
});

describe('partner games', () => {
  async function ready() {
    const a = await admin();
    const id = await partner();
    await settings(a.cookie, id, {
      importUrl: FEED_URL,
      importEnabled: true,
      exportEnabled: false,
    });
    return { a, id };
  }
  const search = (body: object = {}, cookie?: string) =>
    call('post', '/api/partner-games/search', cookie, body);

  it('pulls the feed, maps systems, skips 18+, blocks bad texts and survives broken items', async () => {
    const { a, id } = await ready();
    const [sys] = await db.select().from(gameSystems).limit(1);
    nextFeed = async () =>
      feed([
        item({ id: 'a', system: sys!.name.toUpperCase() }),
        item({ id: 'b', ageRating: '18+' }),
        item({ id: 'c', title: BAD }),
        { id: 'broken' },
        item({ id: 'd', startsAt: inDays(-1) }),
        item({ id: 'a', title: 'Дубль' }),
      ]);
    const r = await call('post', `/api/admin/partners/${id}/feed/pull`, a.cookie);
    expect(r.status).toBe(200);
    expect(fetched).toEqual([FEED_URL]);
    expect(r.body.lastError).toBeNull();
    expect(r.body.games).toHaveLength(4);
    const byTitle = Object.fromEntries(r.body.games.map((g: { title: string }) => [g.title, g]));
    expect(byTitle[BAD].textBlocked).toBe(true);

    const s = await search();
    expect(s.body.applicable).toBe(true);
    expect(s.body.items.map((g: { title: string }) => g.title)).toEqual(['Підземелля дракона']);
    expect(s.body.items[0]).toMatchObject({ partner: { name: 'Ігровий сайт' }, priceUah: 0 });
    const rows = await db.select().from(externalGames).where(eq(externalGames.extId, 'a'));
    expect(rows[0]!.systemId).toBe(sys!.id);
    expect((await search({ systemIds: [sys!.id] })).body.items).toHaveLength(1);
    expect((await search({ systemIds: [sys!.id + 1000] })).body.items).toHaveLength(0);
  });

  it('applies the same filters; filters it cannot apply hide the block', async () => {
    const { a, id } = await ready();
    nextFeed = async () =>
      feed([
        item({ id: 'on', format: 'online', priceUah: 0 }),
        item({
          id: 'off',
          format: 'offline',
          city: "Кам'янець",
          priceUah: 200,
          seats: { free: 0, total: 4 },
        }),
        item({ id: 'teen', ageRating: '16+', startsAt: inDays(10) }),
      ]);
    await call('post', `/api/admin/partners/${id}/feed/pull`, a.cookie);
    const ids = async (body: object, cookie?: string) =>
      (await search(body, cookie)).body.items.map(
        (g: { title: string; city: string | null }) => g.city ?? g.title,
      );
    expect(await ids({ format: 'offline' })).toEqual(["Кам'янець"]);
    expect(await ids({ city: 'кам’янець' })).toEqual(["Кам'янець"]);
    expect((await ids({ priceMode: 'free' })).length).toBe(1);
    expect(await ids({ priceMode: 'paid', priceMax: 150 })).toEqual([]);
    expect((await ids({ hasFreeSlots: true })).length).toBe(1);
    // 16+ — лише тим, кому вже є 16; гостю — ні.
    expect((await search()).body.items).toHaveLength(2);
    const adult = await userWithAge(20, 'xadult');
    expect((await search({}, adult.cookie)).body.items).toHaveLength(3);
    expect(await search({ genreIds: [1] })).toMatchObject({
      body: { applicable: false, items: [] },
    });
  });

  it('a click redirects and is counted; hidden games and dead partnerships disappear', async () => {
    const { a, id } = await ready();
    nextFeed = async () => feed([item({ id: 'x' })]);
    const pulled = await call('post', `/api/admin/partners/${id}/feed/pull`, a.cookie);
    const gid = pulled.body.games[0].id as number;
    const go = await request(app).get(`/api/partner-games/${gid}/go`);
    expect(go.status).toBe(302);
    expect(go.headers.location).toBe('https://partner.example/games/1');
    await request(app).get(`/api/partner-games/${gid}/go`).set('User-Agent', 'Googlebot');
    expect((await call('get', `/api/admin/partners/${id}/feed`, a.cookie)).body.stats.clicks).toBe(
      1,
    );

    expect(
      (await call('put', `/api/admin/partner-games/${gid}/hidden`, a.cookie, { hidden: true }))
        .status,
    ).toBe(204);
    expect((await search()).body.items).toHaveLength(0);
    expect((await request(app).get(`/api/partner-games/${gid}/go`)).status).toBe(404);
    // Приховане лишається прихованим після нового завантаження.
    await call('post', `/api/admin/partners/${id}/feed/pull`, a.cookie);
    expect((await search()).body.items).toHaveLength(0);
    await call('put', `/api/admin/partner-games/${gid}/hidden`, a.cookie, { hidden: false });
    expect((await search()).body.items).toHaveLength(1);

    await db.update(partnerships).set({ status: 'paused' }).where(eq(partnerships.partnerId, id));
    expect((await search()).body.items).toHaveLength(0);
  });

  it('a failed pull keeps the error code and the old games; the job pulls live feeds only', async () => {
    const { a, id } = await ready();
    nextFeed = async () => feed([item({ id: 'keep' })]);
    await call('post', `/api/admin/partners/${id}/feed/pull`, a.cookie);
    nextFeed = async () => {
      throw new FeedPullError('timeout');
    };
    const r = await call('post', `/api/admin/partners/${id}/feed/pull`, a.cookie);
    expect(r.body.lastError).toBe('timeout');
    expect(r.body.games).toHaveLength(1);
    nextFeed = async () => ({ format: 'other' });
    expect(
      (await call('post', `/api/admin/partners/${id}/feed/pull`, a.cookie)).body.lastError,
    ).toBe('bad_format');

    const dead = await partner([]);
    await db
      .insert(partnerFeeds)
      .values({ partnerId: dead, importUrl: FEED_URL, importEnabled: true });
    fetched.length = 0;
    nextFeed = async () => feed([item({ id: 'k2' })]);
    expect(await pullPartnerFeeds(deps)).toBe(1);
    expect(fetched).toEqual([FEED_URL]);

    // Інша адреса чи вимкнений імпорт прибирають завантажені ігри.
    await settings(a.cookie, id, { importUrl: null, importEnabled: false, exportEnabled: false });
    expect(await db.select().from(externalGames).where(eq(externalGames.partnerId, id))).toEqual(
      [],
    );
  });

  it('links to other sites are dropped; the partner website host is allowed', async () => {
    const { a, id } = await ready();
    await db
      .update(partners)
      .set({ websiteUrl: 'https://www.partner-club.example' })
      .where(eq(partners.id, id));
    nextFeed = async () =>
      feed([
        item({ id: 'own', url: 'https://games.partner.example/1' }),
        item({ id: 'site', url: 'https://partner-club.example/g/2' }),
        item({ id: 'phish', url: 'https://phish.example/login' }),
      ]);
    const r = await call('post', `/api/admin/partners/${id}/feed/pull`, a.cookie);
    expect(r.body.games.map((g: { url: string }) => g.url).sort()).toEqual([
      'https://games.partner.example/1',
      'https://partner-club.example/g/2',
    ]);
  });

  it('import switched off — the link is gone', async () => {
    const { a, id } = await ready();
    nextFeed = async () => feed([item({ id: 'x' })]);
    const pulled = await call('post', `/api/admin/partners/${id}/feed/pull`, a.cookie);
    const gid = pulled.body.games[0].id as number;
    await db
      .update(partnerFeeds)
      .set({ importEnabled: false })
      .where(eq(partnerFeeds.partnerId, id));
    expect((await request(app).get(`/api/partner-games/${gid}/go`)).status).toBe(404);
  });

  it('an address changed during the pull — the old site games are not written', async () => {
    const { a, id } = await ready();
    nextFeed = async () => {
      await db
        .update(partnerFeeds)
        .set({ importUrl: 'https://other.example/feed.json' })
        .where(eq(partnerFeeds.partnerId, id));
      return feed([item({ id: 'old' })]);
    };
    await pullPartnerFeeds(deps);
    expect(await db.select().from(externalGames).where(eq(externalGames.partnerId, id))).toEqual(
      [],
    );
    const f = await call('get', `/api/admin/partners/${id}/feed`, a.cookie);
    expect(f.body.lastPullAt).toBeNull();
  });

  it('rejects a non-https feed address', async () => {
    const a = await admin();
    const id = await partner();
    const r = await settings(a.cookie, id, {
      importUrl: 'http://partner.example/feed.json',
      importEnabled: true,
      exportEnabled: false,
    });
    expect(r.status).toBe(400);
  });
});
