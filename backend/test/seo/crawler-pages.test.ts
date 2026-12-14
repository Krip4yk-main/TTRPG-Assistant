import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { eq } from 'drizzle-orm';
import { createApp } from '../../src/app.js';
import { games, gameSystems } from '../../src/db/schema/index.js';
import { t } from '../../src/seo/crawler-pages.js';
import { NEWCOMERS_PATHS } from '../../src/seo/seo.routes.js';
import { closeDeps, resetDb, testDeps } from '../helpers.js';
import { harness } from '../games/fixtures.js';

const deps = await testDeps({ PUBLIC_BASE_URL: 'https://nri.example' });
const { db, redis } = deps;
const app = createApp(deps);
const h = harness(deps, app);

beforeEach(async () => {
  await redis.flushdb();
  await resetDb(db);
});
afterAll(() => closeDeps(deps));

const inDays = (d: number) =>
  new Date(Math.floor((Date.now() + d * 86_400_000) / 60_000) * 60_000).toISOString();
const get = (path: string) => request(app).get(`/api/seo${path}`);

async function game(patch: Record<string, unknown> = {}) {
  const gm = await h.userWithAge(30, `gm_${Math.round(Math.random() * 1e6)}`);
  return h.createGame(
    gm.cookie,
    {
      title: 'Ніч над Гаванню',
      description: 'Перший абзац.\n\nДругий <b>абзац</b>.',
      kind: 'oneshot',
      recurrence: 'none',
      weekdays: [],
      startsAt: inDays(3),
      ...patch,
    },
    true,
  );
}

describe('pages for search crawlers', () => {
  it('texts come from the same file as the site', () => {
    expect(t('collections.online.title')).toBe('Настільні рольові ігри онлайн');
    expect(t('collections.city.title', { where: 'у Львові' })).toBe(
      'Настільні рольові ігри у Львові',
    );
    expect(t('no.such.key')).toBe('');
  });

  it('game page: full HTML, escaped, canonical, Event JSON-LD and the card image', async () => {
    const id = await game();
    const res = await get(`/games/${id}`);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/html/);
    expect(res.headers['set-cookie']).toBeUndefined();
    expect(res.text).toContain('<h1>Ніч над Гаванню</h1>');
    expect(res.text).toContain('<p>Перший абзац.</p>');
    expect(res.text).toContain('Другий &lt;b&gt;абзац&lt;/b&gt;.');
    expect(res.text).not.toContain('<b>абзац');
    expect(res.text).toContain(`<link rel="canonical" href="https://nri.example/games/${id}">`);
    const ld = /<script type="application\/ld\+json">(.*?)<\/script>/s.exec(res.text)![1]!;
    expect(JSON.parse(ld)).toMatchObject({ '@type': 'Event', name: 'Ніч над Гаванню' });
    expect(res.text).toMatch(
      new RegExp(`og:image" content="https://nri.example/api/og/games/${id}/image.png\\?v=`),
    );
    expect(res.text).not.toContain('noindex');
    expect(res.text).not.toContain('Заявку подаєте');
  });

  it('Event JSON-LD — as in the app: recruiting with a known next session; a started game without «show when full» — none', async () => {
    const id = await game();
    const ld = (html: string) =>
      [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/gs)].map(
        (m) => JSON.parse(m[1]!) as { '@type': string; startDate?: string; endDate?: string },
      );
    const [event] = ld((await get(`/games/${id}`)).text);
    expect(event).toMatchObject({ '@type': 'Event' });
    expect(event!.startDate).toBeDefined();
    expect(event!.endDate).toBeDefined();
    await db.update(games).set({ status: 'started', showWhenFull: false }).where(eq(games.id, id));
    await redis.flushdb();
    const started = await get(`/games/${id}`);
    expect(started.status).toBe(200);
    expect(ld(started.text)).toEqual([]);
  });

  it('«Новачку»: every chapter from the sitemap is a full article; unknown — 404', async () => {
    for (const path of NEWCOMERS_PATHS) {
      const res = await get(path);
      expect(res.status, path).toBe(200);
      expect(res.text).toContain(`<link rel="canonical" href="https://nri.example${path}">`);
      expect(res.text).toMatch(/<h1>[^<]{5,}<\/h1>/);
      expect(res.text.match(/<h2>[^<]+<\/h2>/g)!.length).toBeGreaterThan(2);
      expect(res.text).not.toMatch(/<h2><\/h2>|undefined|\[object|newcomers\.guide/);
    }
    const bg3 = (await get('/newcomers/after-bg3')).text;
    expect(bg3).toContain('<title>Після Baldur&#39;s Gate 3: як спробувати D&amp;D за столом');
    expect(bg3).toContain('Звички з гри, які не спрацюють');
    expect((await get('/newcomers/first-game')).text).toContain('Приходьте вчасно');
    const missing = await get('/newcomers/constructor');
    expect(missing.status).toBe(404);
    expect(missing.text).toContain('noindex');
  });

  it('a page that does not exist: 404 without canonical; leading zeros share one cache entry', async () => {
    const res = await get('/games/999999');
    expect(res.status).toBe(404);
    expect(res.text).not.toContain('rel="canonical"');
    const id = await game();
    await get(`/games/${id}`);
    await get(`/games/00${id}`);
    expect((await redis.keys('seo:page:v1:g:*')).length).toBe(1);
  });

  it('hidden, age-restricted, draft — no details, noindex; unknown — 404', async () => {
    const hidden = await game({ unlisted: true, title: 'Для своїх' });
    const adult = await game({ ageRating: '18+', title: 'Доросла' });
    const draft = await h.createGame((await h.userWithAge(30, 'gm_draft')).cookie, {
      title: 'Чернетка',
      kind: 'oneshot',
      recurrence: 'none',
      weekdays: [],
      startsAt: inDays(3),
    });
    for (const [id, title] of [
      [hidden, 'Для своїх'],
      [adult, 'Доросла'],
      [draft, 'Чернетка'],
    ] as const) {
      const res = await get(`/games/${id}`);
      expect(res.status).toBe(200);
      expect(res.text).toContain('<meta name="robots" content="noindex">');
      expect(res.text).not.toContain(title);
    }
    expect((await get('/games/999999')).status).toBe(404);
    expect((await get('/games/abc')).status).toBe(404);
    expect((await get(`/games/${hidden}/edit`)).status).toBe(404);
  });

  it('collections: title, intro, the nearest games and the other collections; unknown — 404', async () => {
    const online = await game({ title: 'Онлайн-гра', format: 'online' });
    const hidden = await game({ title: 'Прихована', unlisted: true });
    const res = await get('/games/online');
    expect(res.status).toBe(200);
    expect(res.text).toContain(`<h1>${t('collections.online.title')}</h1>`);
    expect(res.text).toContain(t('collections.online.intro'));
    expect(res.text).toContain(`<a href="/games/${online}">Онлайн-гра</a>`);
    expect(res.text).not.toContain(`/games/${hidden}"`);
    expect(res.text).toContain('<a href="/games/city/lviv">Львів</a>');
    expect(res.text).toContain('"@type":"ItemList"');
    expect((await get('/games/city/lviv')).text).toContain('Настільні рольові ігри у Львові');
    expect((await get('/games/city/atlantis')).status).toBe(404);
    expect((await get('/games/new')).status).toBe(404);
    const [s] = await db.select().from(gameSystems).limit(1);
    const sys = await get(`/games/system/${s!.slug}`);
    expect(sys.status).toBe(200);
    expect(sys.text).toContain(s!.name.replace(/&/g, '&amp;'));
    expect((await get('/games/system/no-such-system')).status).toBe(404);
  });

  it('home: what the site is, both audiences, the nearest games; cached for a minute, not in shared caches', async () => {
    const id = await game();
    const res = await get('/home');
    expect(res.status).toBe(200);
    expect(res.text).toContain(`<h1>${t('landing.title')}</h1>`);
    expect(res.text).toContain(t('landing.gm.title'));
    expect(res.text).toContain(t('landing.player.title'));
    expect(res.text).toContain(`/games/${id}"`);
    // Та сама адреса людям — застосунок: спільні кеші сторінку бота не зберігають.
    expect(res.headers['cache-control']).toBe('private, max-age=60');
    expect(res.headers['vary']).toMatch(/User-Agent/);
    await db.update(games).set({ title: 'Інша назва' }).where(eq(games.id, id));
    expect((await get('/home')).text).not.toContain('Інша назва');
  });
});
