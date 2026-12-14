import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/app.js';
import { NEWCOMERS_PATHS } from '../../src/seo/seo.routes.js';
import { renderPng } from '../../src/seo/og-image.js';
import { games, gameSystems, genres, sponsors, userProfiles } from '../../src/db/schema/index.js';
import { closeDeps, createUser, resetDb, testDeps } from '../helpers.js';
import { bornYearsAgo } from '../games/fixtures.js';

const deps = await testDeps();
const { db, redis } = deps;
const app = createApp(deps);
const BASE = deps.env.PUBLIC_BASE_URL;

let gmId = 0;
beforeEach(async () => {
  gmId = 0;
  await redis.flushdb();
  await resetDb(db);
});
afterAll(async () => {
  await redis.flushdb();
  await closeDeps(deps);
});

async function insertGame(patch: Partial<typeof games.$inferInsert> = {}): Promise<number> {
  if (!gmId) gmId = (await createUser(db, { nickname: 'Gm' })).id;
  const [s] = await db.select({ id: gameSystems.id }).from(gameSystems).limit(1);
  const [g] = await db.select({ id: genres.id }).from(genres).limit(1);
  const [r] = await db
    .insert(games)
    .values({
      gmUserId: gmId,
      title: 'Гра',
      description: 'Опис гри',
      systemId: s!.id,
      genreId: g!.id,
      format: 'online',
      kind: 'campaign',
      startsAt: new Date(Date.now() + 30 * 86_400_000),
      durationMinutes: 240,
      recurrence: 'none',
      weekdays: [],
      timezone: 'Europe/Kyiv',
      minPlayers: 1,
      maxPlayers: 5,
      status: 'recruiting',
      publishedAt: new Date(),
      ...patch,
    })
    .$returningId();
  return r!.id;
}

describe('sitemap.xml / robots.txt', () => {
  it('lists public games and active profiles only', async () => {
    const open = await insertGame();
    const started = await insertGame({ status: 'started' });
    const adult = await insertGame({ ageRating: '18+' });
    const draft = await insertGame({ status: 'draft' });
    const done = await insertGame({ status: 'finished' });
    const del = await createUser(db, { status: 'deleted' });
    const res = await request(app).get('/sitemap.xml');
    for (const path of [
      '/updates',
      '/terms',
      '/privacy',
      ...NEWCOMERS_PATHS,
      '/systems',
      '/time',
    ]) {
      expect(res.text).toContain(`<loc>${BASE}${path}</loc>`);
    }
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/xml/);
    expect(res.headers['cache-control']).toBe('public, max-age=3600');
    expect(res.headers['set-cookie']).toBeUndefined();
    expect(res.text).toContain(`<loc>${BASE}/games/${open}</loc>`);
    expect(res.text).toContain(`<loc>${BASE}/games/${started}</loc>`);
    expect(res.text).toContain(`<loc>${BASE}/about</loc>`);
    expect(res.text).toContain(`<loc>${BASE}/sponsors</loc>`);
    expect(res.text).toContain(`<loc>${BASE}/sponsors/list</loc>`);
    // «Підтримати» прихована, доки не задано сторінку «Бази» (План 71).
    expect(res.text).not.toContain(`<loc>${BASE}/support</loc>`);
    expect(res.text).toContain('<lastmod>');
    for (const id of [adult, draft, done]) expect(res.text).not.toContain(`/games/${id}<`);
    expect(res.text).not.toContain(del.publicId);
    const gm = await db.query.users.findFirst();
    expect(res.text).toContain(`${BASE}/users/${gm!.publicId}<`);
  });

  it('collections: fixed ones always; systems and cities only with open games', async () => {
    const [sys] = await db.select().from(gameSystems).limit(2);
    const systems = await db.select().from(gameSystems);
    const other = systems.find((x) => x.id !== sys!.id)!;
    await insertGame({ systemId: sys!.id, format: 'offline', city: 'київ' });
    await insertGame({ systemId: other.id, status: 'draft', format: 'offline', city: 'Львів' });
    await insertGame({ format: 'offline', city: 'Бровари' });
    const res = await request(app).get('/sitemap.xml');
    for (const p of ['online', 'newcomers', 'oneshots'])
      expect(res.text).toContain(`<loc>${BASE}/games/${p}</loc>`);
    expect(res.text).toContain(`<loc>${BASE}/games/system/${sys!.slug}</loc>`);
    expect(res.text).not.toContain(`/games/system/${other.slug}<`);
    expect(res.text).toContain(`<loc>${BASE}/games/city/kyiv</loc>`);
    expect(res.text).not.toContain('/games/city/lviv');
    expect(res.text.match(/\/games\/city\//g)).toHaveLength(1);
  });

  it('past one-shots are not listed; running campaigns are', async () => {
    const past = await insertGame({ startsAt: new Date(Date.now() - 86_400_000) });
    const running = await insertGame({
      recurrence: 'weekly',
      weekdays: [0],
      startsAt: new Date(Date.now() - 14 * 86_400_000),
    });
    const res = await request(app).get('/sitemap.xml');
    expect(res.text).not.toContain(`/games/${past}<`);
    expect(res.text).toContain(`/games/${running}<`);
    const og = await request(app).get(`/api/og/games/${past}`);
    expect(og.text).toContain('<meta name="robots" content="noindex">');
  });

  it('robots.txt points to the sitemap', async () => {
    const res = await request(app).get('/robots.txt');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/plain/);
    expect(res.text).toContain(`Sitemap: ${BASE}/sitemap.xml`);
    expect(res.text).toContain('Disallow: /api/');
    expect(res.text).toContain('Disallow: /account');
    expect(res.text).toContain('Allow: /');
  });

  it('robots.txt blocks AI training crawlers but not regular search engines', async () => {
    const res = await request(app).get('/robots.txt');
    expect(res.text).toContain('User-agent: GPTBot\nDisallow: /');
    expect(res.text).toContain('User-agent: ClaudeBot\nDisallow: /');
    expect(res.text).toContain('User-agent: Google-Extended\nDisallow: /');
    expect(res.text).not.toContain('User-agent: Googlebot');
    expect(res.text).toContain('User-agent: *\nAllow: /');
  });
});

describe('dev environment indexing', () => {
  it('sends noindex headers and Disallow: / on dev only', async () => {
    const devApp = createApp({ ...deps, env: { ...deps.env, DEPLOY_ENV: 'dev' } });
    const robots = await request(devApp).get('/robots.txt');
    expect(robots.text).toContain('Disallow: /\n');
    expect(robots.text).not.toContain('Allow: /\n');
    expect(robots.text).not.toContain('Sitemap');
    expect(robots.headers['x-robots-tag']).toBe('noindex, nofollow');
    const health = await request(devApp).get('/api/health/live');
    expect(health.headers['x-robots-tag']).toBe('noindex, nofollow');

    const prodApp = createApp({ ...deps, env: { ...deps.env, DEPLOY_ENV: 'prod' } });
    expect((await request(prodApp).get('/robots.txt')).headers['x-robots-tag']).toBeUndefined();
    expect((await request(app).get('/api/health/live')).headers['x-robots-tag']).toBeUndefined();
  });
});

describe('og previews', () => {
  it('sponsors page: static og tags with the absolute promo image on prod', async () => {
    const prodApp = createApp({
      ...deps,
      env: { ...deps.env, DEPLOY_ENV: 'prod', PUBLIC_BASE_URL: 'https://nri.example/' },
    });
    const res = await request(prodApp).get('/api/og/sponsors');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/html/);
    expect(res.text).toContain('<title>Спонсорам — НРІ Асистент</title>');
    expect(res.text).toContain('<meta property="og:title" content="Спонсорам — НРІ Асистент">');
    expect(res.text).toContain('<meta property="og:url" content="https://nri.example/sponsors">');
    expect(res.text).toMatch(/<meta property="og:description" content="[^"]*t\.me\/krip4yk/);
    expect(res.text).toContain(
      '<meta property="og:image" content="https://nri.example/assets/promo/nri-promo-og.jpg">',
    );
    expect(res.text).toContain('<meta property="og:image:width" content="1200">');
    expect(res.text).toContain('<meta property="og:image:height" content="630">');
    expect(res.text).toMatch(/<meta property="og:image:alt" content="[^"]*Знайди свою партію/);
    expect(res.text).toContain('<meta name="twitter:card" content="summary_large_image">');
    expect(res.text).not.toContain('noindex');
  });

  it('sponsors page is noindex on dev', async () => {
    const devApp = createApp({ ...deps, env: { ...deps.env, DEPLOY_ENV: 'dev' } });
    const res = await request(devApp).get('/api/og/sponsors');
    expect(res.status).toBe(200);
    expect(res.text).toContain('<meta name="robots" content="noindex">');
    expect(res.headers['x-robots-tag']).toBe('noindex, nofollow');
  });

  it('sponsors list page: static og tags, no sponsor data; noindex on dev only', async () => {
    await db.insert(sponsors).values([
      { name: 'Прихований', description: 'D', logoUrl: 'https://img.example/d.png' },
      {
        name: 'Публічний',
        description: 'D',
        logoUrl: 'https://img.example/p.png',
        status: 'published',
      },
    ]);
    const prodApp = createApp({
      ...deps,
      env: { ...deps.env, DEPLOY_ENV: 'prod', PUBLIC_BASE_URL: 'https://nri.example/' },
    });
    const res = await request(prodApp).get('/api/og/sponsors-list');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/html/);
    expect(res.text).toContain('<title>Спонсори — НРІ Асистент</title>');
    expect(res.text).toContain('<meta property="og:title" content="Спонсори — НРІ Асистент">');
    expect(res.text).toContain(
      '<meta property="og:url" content="https://nri.example/sponsors/list">',
    );
    expect(res.text).toMatch(/<meta property="og:description" content="[^"]+">/);
    expect(res.text).toContain(
      '<meta property="og:image" content="https://nri.example/assets/promo/nri-promo-og.jpg">',
    );
    expect(res.text).not.toContain('noindex');
    expect(res.text).not.toContain('Прихований');
    const devApp = createApp({ ...deps, env: { ...deps.env, DEPLOY_ENV: 'dev' } });
    const dev = await request(devApp).get('/api/og/sponsors-list');
    expect(dev.text).toContain('<meta name="robots" content="noindex">');
    expect(dev.headers['x-robots-tag']).toBe('noindex, nofollow');
    const sitemap = await request(app).get('/sitemap.xml');
    expect(sitemap.text).not.toContain('Прихований');
    expect(sitemap.text).not.toContain('img.example');
  });

  it('escapes game title and builds og tags', async () => {
    const id = await insertGame({
      title: '<script>alert("x")</script>&',
      coverUrl: 'https://img.example/a.png?x=1&y="2"',
    });
    const res = await request(app).get(`/api/og/games/${id}`);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/html/);
    expect(res.text).not.toContain('<script>');
    expect(res.text).toContain('&lt;script&gt;');
    expect(res.text).toContain(`<meta property="og:url" content="${BASE}/games/${id}">`);
    expect(res.text).toContain('og:type" content="website"');
    expect(res.text).toContain('twitter:card');
    expect(res.text).toContain('og:description');
    expect(res.text).not.toContain('noindex');
  });

  it('truncates long descriptions to 200 chars on a word boundary', async () => {
    const id = await insertGame({ description: 'слово '.repeat(100) });
    const res = await request(app).get(`/api/og/games/${id}`);
    const m = /og:description" content="([^"]*)"/.exec(res.text)!;
    expect(m[1]!.length).toBeLessThanOrEqual(200);
    expect(m[1]!.endsWith('слово…')).toBe(true);
  });

  it('18+ games, drafts and cancelled get neutral meta with noindex', async () => {
    const adult = await insertGame({ ageRating: '18+', title: 'Секрет', description: 'таємниця' });
    const draft = await insertGame({ status: 'draft', title: 'Чернетка', description: 'таємниця' });
    const cancelled = await insertGame({ status: 'cancelled', description: 'таємниця' });
    for (const id of [adult, draft, cancelled]) {
      const res = await request(app).get(`/api/og/games/${id}`);
      expect(res.status).toBe(200);
      expect(res.text).toContain('<meta name="robots" content="noindex">');
      expect(res.text).not.toContain('таємниця');
      expect(res.text).not.toContain('Секрет');
      expect(res.text).not.toContain('Чернетка');
      expect(res.text).not.toContain('og:description');
    }
  });

  it('game without a cover: generated card image in og tags, served as a cached PNG', async () => {
    const prodApp = createApp({
      ...deps,
      env: { ...deps.env, DEPLOY_ENV: 'prod', PUBLIC_BASE_URL: 'https://nri.example/' },
    });
    const id = await insertGame({ title: 'Туман' });
    const res = await request(prodApp).get(`/api/og/games/${id}`);
    const m = /<meta property="og:image" content="([^"]+)">/.exec(res.text);
    expect(m?.[1]).toMatch(
      new RegExp(`^https://nri\\.example/api/og/games/${id}/image\\.png\\?v=[0-9a-f]{16}$`),
    );
    expect(res.text).toContain('<meta property="og:image:width" content="1200">');
    expect(res.text).toContain('<meta property="og:image:height" content="630">');
    expect(res.text).toContain('og:image:alt" content="Оголошення про набір гравців: Туман"');
    expect(res.text).toContain('summary_large_image');

    const img = await request(prodApp).get(new URL(m![1]!).pathname).buffer(true);
    expect(img.status).toBe(200);
    expect(img.headers['content-type']).toBe('image/png');
    expect(img.headers['cache-control']).toBe('public, max-age=3600');
    expect(img.headers['set-cookie']).toBeUndefined();
    expect(Buffer.from(img.body).subarray(1, 4).toString()).toBe('PNG');
    expect(await redis.keys('og:img:v1:*')).toHaveLength(1);
    const again = await request(prodApp).get(`/api/og/games/${id}/image.png`).buffer(true);
    expect(Buffer.compare(Buffer.from(again.body), Buffer.from(img.body))).toBe(0);
  });

  it('characters XML forbids in the title do not break the preview or the image', async () => {
    const id = await insertGame({ title: 'Гра\uFFFF з \uFFFEсимволом' });
    const prodApp = createApp({
      ...deps,
      env: { ...deps.env, DEPLOY_ENV: 'prod', PUBLIC_BASE_URL: 'https://nri.example/' },
    });
    expect((await request(prodApp).get(`/api/og/games/${id}`)).status).toBe(200);
    expect((await request(app).get(`/api/og/games/${id}/image.png`)).status).toBe(200);
    expect((await request(app).get(`/api/og/games/${id}/story.png`)).status).toBe(200);
  });

  it('a cover is the backdrop of the card: always our card in og tags; a failed cover — plain card, cached briefly', async () => {
    const tiny = renderPng(
      '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="#3a7"/></svg>',
    ).toString('base64');
    const asked: string[] = [];
    let ok = true;
    const coverApp = createApp({
      ...deps,
      env: { ...deps.env, DEPLOY_ENV: 'prod', PUBLIC_BASE_URL: 'https://nri.example/' },
      coverLoader: async (url) => {
        asked.push(url);
        return ok ? { mime: 'image/png', base64: tiny } : null;
      },
    });
    const id = await insertGame({ title: 'З обкладинкою', coverUrl: 'https://img.example/c.png' });
    const meta = await request(coverApp).get(`/api/og/games/${id}`);
    expect(meta.text).toMatch(
      new RegExp(`og:image" content="[^"]*/api/og/games/${id}/image\\.png\\?v=[0-9a-f]{16}"`),
    );
    expect(meta.text).not.toContain('img.example');
    for (const kind of ['image', 'story', 'week']) {
      const img = await request(coverApp).get(`/api/og/games/${id}/${kind}.png`).buffer(true);
      expect(img.status).toBe(200);
      expect(Buffer.from(img.body).subarray(1, 4).toString()).toBe('PNG');
    }
    expect(asked).toEqual(Array(3).fill('https://img.example/c.png'));
    // Повтор — з кешу, без нового завантаження.
    await request(coverApp).get(`/api/og/games/${id}/image.png`);
    expect(asked).toHaveLength(3);

    await redis.flushdb();
    ok = false;
    const plain = await request(coverApp).get(`/api/og/games/${id}/image.png`).buffer(true);
    expect(plain.status).toBe(200);
    const [key] = await redis.keys('og:img:v1:*');
    expect(await redis.ttl(key!)).toBeLessThanOrEqual(600);
  });

  it('no card image for 18+, drafts, cancelled, unknown or malformed ids', async () => {
    const adult = await insertGame({ ageRating: '18+' });
    const draft = await insertGame({ status: 'draft' });
    const cancelled = await insertGame({ status: 'cancelled' });
    for (const path of [adult, draft, cancelled, 999999, 'abc'].map(
      (id) => `/api/og/games/${id}/image.png`,
    )) {
      const res = await request(app).get(path);
      expect(res.status).toBe(404);
    }
    expect(await redis.keys('og:img:v1:*')).toHaveLength(0);
  });

  it('site pages (home, time, newcomers): og tags with their own card; unknown → 404', async () => {
    const prodApp = createApp({
      ...deps,
      env: { ...deps.env, DEPLOY_ENV: 'prod', PUBLIC_BASE_URL: 'https://nri.example/' },
    });
    const cases = [
      ['home', 'https://nri.example/', 'знайди свою партію'],
      ['time', 'https://nri.example/time', 'Спільний час'],
      ['newcomers', 'https://nri.example/newcomers', 'Новачку'],
    ] as const;
    for (const [kind, url, title] of cases) {
      const res = await request(prodApp).get(`/api/og/site/${kind}`);
      expect(res.status).toBe(200);
      // Без og:url: та сама картка й на /time/<токен> — Facebook не вестиме на загальну сторінку.
      expect(res.text).not.toContain('og:url');
      void url;
      expect(res.text).toMatch(new RegExp(`og:title" content="[^"]*${title}`));
      expect(res.text).toContain(
        `<meta property="og:image" content="https://nri.example/api/og/site/${kind}.png">`,
      );
      expect(res.text).toContain('summary_large_image');
      expect(res.text).not.toContain('noindex');
      const img = await request(prodApp).get(`/api/og/site/${kind}.png`).buffer(true);
      expect(img.status).toBe(200);
      expect(img.headers['content-type']).toBe('image/png');
      expect(img.headers['set-cookie']).toBeUndefined();
      expect(Buffer.from(img.body).readUInt32BE(16)).toBe(1200);
    }
    expect((await request(prodApp).get('/api/og/site/admin')).status).toBe(404);
    expect((await request(prodApp).get('/api/og/site/admin.png')).status).toBe(404);
  });

  it('story picture 1080×1920 for a recruiting game only', async () => {
    const id = await insertGame({ title: 'Сторіз' });
    const img = await request(app).get(`/api/og/games/${id}/story.png`).buffer(true);
    expect(img.status).toBe(200);
    expect(img.headers['content-type']).toBe('image/png');
    expect(img.headers['set-cookie']).toBeUndefined();
    const png = Buffer.from(img.body);
    expect(png.readUInt32BE(16)).toBe(1080);
    expect(png.readUInt32BE(20)).toBe(1920);
    const adult = await insertGame({ ageRating: '18+' });
    expect((await request(app).get(`/api/og/games/${adult}/story.png`)).status).toBe(404);
  });

  it('game of the week 1080×1350 for a recruiting game only', async () => {
    const id = await insertGame({
      title: 'Гра тижня з дуже довгою назвою, що не влазить у два рядки',
    });
    const img = await request(app).get(`/api/og/games/${id}/week.png`).buffer(true);
    expect(img.status).toBe(200);
    expect(img.headers['content-type']).toBe('image/png');
    expect(img.headers['set-cookie']).toBeUndefined();
    const png = Buffer.from(img.body);
    expect(png.readUInt32BE(16)).toBe(1080);
    expect(png.readUInt32BE(20)).toBe(1350);
    const adult = await insertGame({ ageRating: '18+' });
    expect((await request(app).get(`/api/og/games/${adult}/week.png`)).status).toBe(404);
    expect((await request(app).get('/api/og/games/abc/week.png')).status).toBe(404);
    // Приховану з пошуку гру в добірки не беремо — і картинки «Гра тижня» для неї немає.
    const hidden = await insertGame({ unlisted: true });
    expect((await request(app).get(`/api/og/games/${hidden}/week.png`)).status).toBe(404);
    expect((await request(app).get(`/api/og/games/${hidden}/story.png`)).status).toBe(200);
  });

  it('unknown game → 404 noindex', async () => {
    const res = await request(app).get('/api/og/games/999999');
    expect(res.status).toBe(404);
    expect(res.text).toContain('noindex');
  });

  it('user profile og; deleted user neutral', async () => {
    const u = await createUser(db, {
      nickname: 'Orc<b>',
      avatarUrl: 'https://img.example/u.png',
      birthDate: bornYearsAgo(30),
    });
    await db.insert(userProfiles).values({ userId: u.id, bio: 'Люблю <i>ігри</i>' });
    const res = await request(app).get(`/api/og/users/${u.publicId}`);
    expect(res.status).toBe(200);
    expect(res.text).toContain('og:type" content="profile"');
    expect(res.text).toContain(`${BASE}/users/${u.publicId}`);
    expect(res.text).toContain('Orc&lt;b&gt;');
    expect(res.text).toContain('Люблю &lt;i&gt;ігри&lt;/i&gt;');
    expect(res.text).toContain('https://img.example/u.png');

    const d = await createUser(db, { status: 'deleted', nickname: 'Ghost' });
    const del = await request(app).get(`/api/og/users/${d.publicId}`);
    expect(del.text).toContain('noindex');
    expect(del.text).not.toContain('Ghost');
  });

  it('profile card: og:image on https, PNG for an active user; banned, deleted, unknown → 404', async () => {
    const prodApp = createApp({
      ...deps,
      env: { ...deps.env, DEPLOY_ENV: 'prod', PUBLIC_BASE_URL: 'https://nri.example/' },
    });
    const u = await createUser(db, {
      nickname: 'Майстриня',
      avatarUrl: 'https://img.example/u.png',
    });
    const res = await request(prodApp).get(`/api/og/users/${u.publicId}`);
    const m = /<meta property="og:image" content="([^"]+)">/.exec(res.text);
    expect(m?.[1]).toMatch(
      new RegExp(`^https://nri\\.example/api/og/users/${u.publicId}/image\\.png\\?v=[0-9a-f]{16}$`),
    );
    expect(res.text).toContain('summary_large_image');
    const img = await request(prodApp).get(new URL(m![1]!).pathname).buffer(true);
    expect(img.status).toBe(200);
    expect(img.headers['content-type']).toBe('image/png');
    expect(img.headers['set-cookie']).toBeUndefined();
    const banned = await createUser(db, { nickname: 'Bad', isBanned: true });
    const deleted = await createUser(db, { nickname: 'Gone', status: 'deleted' });
    for (const id of [banned.publicId, deleted.publicId, 'zzzzzzzzzz', 'BAD!!'])
      expect(
        (await request(prodApp).get(`/api/og/users/${encodeURIComponent(id)}/image.png`)).status,
      ).toBe(404);
  });

  it('time poll preview: its title and image, noindex; unknown poll — the general card', async () => {
    const prodApp = createApp({
      ...deps,
      env: { ...deps.env, DEPLOY_ENV: 'prod', PUBLIC_BASE_URL: 'https://nri.example/' },
    });
    const created = await request(prodApp)
      .post('/api/time-polls')
      .set('Cookie', 'nri_csrf=t')
      .set('X-CSRF-Token', 't')
      .send({
        title: 'Сесія <5>',
        timezone: 'Europe/Kyiv',
        startDate: new Date(Date.now() + 86_400_000).toISOString().slice(0, 10),
        days: 3,
        fromHour: 18,
        toHour: 22,
      });
    expect(created.status).toBe(201);
    const token = created.body.token as string;
    const res = await request(prodApp).get(`/api/og/time/${token}`);
    expect(res.status).toBe(200);
    expect(res.text).toContain('og:title" content="Сесія &lt;5&gt; — Спільний час"');
    expect(res.text).toContain(
      `<meta property="og:url" content="https://nri.example/time/${token}">`,
    );
    expect(res.text).toMatch(
      new RegExp(`og:image" content="https://nri\\.example/api/og/time/${token}/image\\.png\\?v=`),
    );
    expect(res.text).toContain('<meta name="robots" content="noindex">');
    const img = await request(prodApp).get(`/api/og/time/${token}/image.png`).buffer(true);
    expect(img.status).toBe(200);
    expect(img.headers['content-type']).toBe('image/png');
    const unknown = await request(prodApp).get('/api/og/time/AAAAAAAAAAAAAAAA');
    expect(unknown.status).toBe(200);
    expect(unknown.text).toContain('/api/og/site/time.png');
    expect((await request(prodApp).get('/api/og/time/AAAAAAAAAAAAAAAA/image.png')).status).toBe(
      404,
    );
  });

  it('hidden bio is not exposed; non-https avatar skipped', async () => {
    const u = await createUser(db, { nickname: 'Shy', avatarUrl: 'http://x.example/a.png' });
    await db
      .insert(userProfiles)
      .values({ userId: u.id, bio: 'приховано', privacy: { bio: false } });
    const res = await request(app).get(`/api/og/users/${u.publicId}`);
    expect(res.status).toBe(200);
    expect(res.text).not.toContain('приховано');
    expect(res.text).not.toContain('og:description');
    expect(res.text).not.toContain('og:image');
  });

  it('banned user is neutral + noindex; pending is 404', async () => {
    const b = await createUser(db, { nickname: 'Banned', isBanned: true });
    const res = await request(app).get(`/api/og/users/${b.publicId}`);
    expect(res.status).toBe(200);
    expect(res.text).toContain('noindex');
    expect(res.text).not.toContain('Banned');
    const p = await createUser(db, { status: 'pending' });
    expect((await request(app).get(`/api/og/users/${p.publicId}`)).status).toBe(404);
  });
});
