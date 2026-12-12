import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { closeDeps, createUser, resetDb, testDeps } from '../helpers.js';
import { harness } from '../games/fixtures.js';

const deps = await testDeps();
const { db, redis } = deps;
const app = createApp(deps);
const h = harness(deps, app);
const base = deps.env.PUBLIC_BASE_URL.replace(/\/+$/, '');

afterAll(() => closeDeps(deps));
beforeEach(async () => {
  await redis.flushdb();
  await resetDb(db);
});

const inDays = (d: number) =>
  new Date(Math.floor((Date.now() + d * 86_400_000) / 60_000) * 60_000).toISOString();

async function staff(role: 'admin' | 'moderator' | 'owner') {
  const u = await createUser(db, { role, nickname: `staff_${role}` });
  return h.login(u.id);
}

describe('GET /api/admin/digest', () => {
  it('лише адмін і власник', async () => {
    expect((await h.call('get', '/api/admin/digest')).status).toBe(401);
    const user = await h.userWithAge(30, 'player_one');
    expect((await h.call('get', '/api/admin/digest', user.cookie)).status).toBe(403);
    expect((await h.call('get', '/api/admin/digest', await staff('moderator'))).status).toBe(403);
    expect((await h.call('get', '/api/admin/digest', await staff('owner'))).status).toBe(200);
  });

  it('відкриті ігри з сесією на 7 днів — назва, деталі й посилання окремим рядком', async () => {
    const gm = await h.userWithAge(30, 'gm_digest');
    const soon = await h.createGame(
      gm.cookie,
      {
        title: 'Ніч над Гаванню',
        kind: 'oneshot',
        recurrence: 'none',
        weekdays: [],
        startsAt: inDays(2),
        priceUah: null,
        experience: 'beginner',
      },
      true,
    );
    const later = await h.createGame(
      gm.cookie,
      { title: 'Далека', kind: 'oneshot', recurrence: 'none', weekdays: [], startsAt: inDays(20) },
      true,
    );
    const adult = await h.createGame(
      gm.cookie,
      {
        title: 'Доросла',
        kind: 'oneshot',
        recurrence: 'none',
        weekdays: [],
        startsAt: inDays(3),
        ageRating: '18+',
      },
      true,
    );
    const draft = await h.createGame(gm.cookie, {
      title: 'Чернетка',
      kind: 'oneshot',
      recurrence: 'none',
      weekdays: [],
      startsAt: inDays(3),
    });

    // Прихована майстром із пошуку — не в добірці.
    const hidden = await h.createGame(
      gm.cookie,
      {
        title: 'Для своїх',
        kind: 'oneshot',
        recurrence: 'none',
        weekdays: [],
        startsAt: inDays(2),
        unlisted: true,
      },
      true,
    );

    const res = await h.call('get', '/api/admin/digest', await staff('admin'));
    expect(res.status).toBe(200);
    expect(res.body.count).toBe(1);
    const lines = (res.body.text as string).split('\n');
    expect(lines[0]).toMatch(/^Відкриті ігри на тиждень/);
    const at = lines.findIndex((l) => l.includes('Ніч над Гаванню'));
    expect(at).toBeGreaterThan(0);
    expect(lines[at]).toContain('Онлайн');
    expect(lines[at]).toContain('безкоштовно');
    expect(lines[at]).toContain('для новачків');
    expect(lines[at + 1]).toBe(`${base}/games/${soon}?utm_source=digest`);
    for (const id of [later, adult, draft]) {
      expect(res.body.text).not.toContain(`/games/${id}?`);
    }
    expect(lines.at(-1)).toBe(`Усі ігри: ${base}/games?utm_source=digest`);
    expect(res.body.games).toEqual([{ id: soon, title: 'Ніч над Гаванню' }]);
    for (const id of [hidden]) expect(res.body.text).not.toContain(`/games/${id}?`);
  });

  it('немає ігор — так і пише', async () => {
    const res = await h.call('get', '/api/admin/digest', await staff('admin'));
    expect(res.body.count).toBe(0);
    expect(res.body.text).toContain('відкритих ігор поки немає');
  });
});

describe('GET /api/admin/digest/image.png', () => {
  it('лише адмін і власник; PNG 1080×1350 без кешу', async () => {
    expect((await h.call('get', '/api/admin/digest/image.png')).status).toBe(401);
    const user = await h.userWithAge(30, 'player_img');
    expect((await h.call('get', '/api/admin/digest/image.png', user.cookie)).status).toBe(403);
    const mod = await staff('moderator');
    expect((await h.call('get', '/api/admin/digest/image.png', mod)).status).toBe(403);
    const gm = await h.userWithAge(30, 'gm_img');
    await h.createGame(
      gm.cookie,
      {
        title: 'Ніч над Гаванню',
        kind: 'oneshot',
        recurrence: 'none',
        weekdays: [],
        startsAt: inDays(2),
      },
      true,
    );
    const res = await h
      .call('get', '/api/admin/digest/image.png', await staff('owner'))
      .buffer(true);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('image/png');
    expect(res.headers['cache-control']).toBe('no-store');
    const png = Buffer.from(res.body as Buffer);
    expect(png.subarray(1, 4).toString()).toBe('PNG');
    expect(png.readUInt32BE(16)).toBe(1080);
    expect(png.readUInt32BE(20)).toBe(1350);
  });
});
