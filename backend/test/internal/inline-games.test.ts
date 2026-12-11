import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/app.js';
import { closeDeps, resetDb, testDeps } from '../helpers.js';
import { harness } from '../games/fixtures.js';
import { clearInlinePool } from '../../src/telegram-inline/inline-games.js';

const deps = await testDeps();
const { db, redis } = deps;
const app = createApp(deps);
const h = harness(deps, app);
const INTERNAL_KEY = deps.env.INTERNAL_API_KEY;
const base = deps.env.PUBLIC_BASE_URL.replace(/\/+$/, '');

afterAll(() => closeDeps(deps));
beforeEach(async () => {
  await redis.flushdb();
  await resetDb(db);
  clearInlinePool();
});

const inDays = (d: number) =>
  new Date(Math.floor((Date.now() + d * 86_400_000) / 60_000) * 60_000).toISOString();

const inline = (q: unknown, key: string | null = INTERNAL_KEY, extra: object = {}) => {
  const r = request(app).post('/api/internal/telegram/inline-games');
  return (key === null ? r : r.set('X-Internal-Key', key)).send(
    q === undefined ? extra : { q, ...extra },
  );
};

describe('POST /api/internal/telegram/inline-games', () => {
  it('лише з внутрішнім ключем', async () => {
    expect((await inline('')).status).toBe(200);
    expect((await inline('', null)).status).toBe(401);
  });

  it('готові оголошення відкритих ігор; пошук за словами з назви, системи й міста', async () => {
    const gm = await h.userWithAge(30, 'gm_inline');
    const night = await h.createGame(
      gm.cookie,
      {
        title: 'Ніч над Гаванню',
        kind: 'oneshot',
        recurrence: 'none',
        weekdays: [],
        startsAt: inDays(2),
        format: 'offline',
        city: 'Київ',
        priceUah: null,
      },
      true,
    );
    await h.createGame(
      gm.cookie,
      {
        title: 'Туман',
        kind: 'oneshot',
        recurrence: 'none',
        weekdays: [],
        startsAt: inDays(3),
        priceUah: 150,
      },
      true,
    );
    await h.createGame(
      gm.cookie,
      {
        title: 'Доросла',
        kind: 'oneshot',
        recurrence: 'none',
        weekdays: [],
        startsAt: inDays(2),
        ageRating: '18+',
      },
      true,
    );

    const all = await inline(undefined);
    expect(all.status).toBe(200);
    expect(all.body.items.map((g: { title: string }) => g.title)).toEqual([
      'Ніч над Гаванню',
      'Туман',
    ]);
    const first = all.body.items[0];
    expect(first.url).toBe(`${base}/games/${night}?utm_source=tg_inline`);
    expect(first.text.split('\n')[0]).toBe('Ніч над Гаванню');
    expect(first.text).toContain('Наживо, Київ');
    expect(first.text).toContain('Безкоштовно');
    expect(first.text.endsWith(first.url)).toBe(true);
    expect(all.body.items[1].text).toContain('150 грн за сесію');

    const kyiv = await inline('КИЇВ ніч');
    expect(kyiv.body.items.map((g: { id: number }) => g.id)).toEqual([night]);
    expect((await inline('дракон')).body.items).toEqual([]);
    expect((await inline('x'.repeat(65))).status).toBe(400);
    // Місто з запиту — фільтр пошуку; решта слів — відбір.
    expect((await inline('київ')).body.items.map((g: { id: number }) => g.id)).toEqual([night]);
    expect((await inline('київ туман')).body.items).toEqual([]);
    // /games — своя мітка джерела.
    const games = await inline('', INTERNAL_KEY, { source: 'tg_games' });
    expect(games.body.items[0].url).toBe(`${base}/games/${night}?utm_source=tg_games`);
  });
});
