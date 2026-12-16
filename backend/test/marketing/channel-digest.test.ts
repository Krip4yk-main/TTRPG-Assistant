import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { eq } from 'drizzle-orm';
import { TELEGRAM_CAPTION_MAX, type GameCardDto } from '@nri/shared';
import { createApp } from '../../src/app.js';
import { channelDigests } from '../../src/db/schema/index.js';
import {
  claimChannelDigest,
  digestCaption,
  digestSlot,
  markChannelDigestFailed,
  markChannelDigestSent,
  queueChannelDigest,
} from '../../src/marketing/channel-digest.js';
import { closeDeps, resetDb, testDeps } from '../helpers.js';
import { harness } from '../games/fixtures.js';

const deps = await testDeps({ TELEGRAM_GAMES_CHANNEL_ID: '@nri_games' });
const { db, redis } = deps;
const app = createApp(deps);
const h = harness(deps, app);
const key = deps.env.INTERNAL_API_KEY;

afterAll(() => closeDeps(deps));
beforeEach(async () => {
  await redis.flushdb();
  await resetDb(db);
});

/** Найближчий понеділок (не сьогодні), `hourUtc` за UTC; у грудні Київ — UTC+2. */
function nextMonday(hourUtc: number): Date {
  const d = new Date();
  d.setUTCHours(hourUtc, 0, 0, 0);
  do d.setUTCDate(d.getUTCDate() + 1);
  while (d.getUTCDay() !== 1);
  return d;
}
const MONDAY = nextMonday(9); // 11:00 за Києвом узимку, 12:00 улітку — у вікні.

async function game(title: string, startsAt: Date) {
  const gm = await h.userWithAge(30, `gm_${title.length}_${Math.round(Math.random() * 1e6)}`);
  return h.createGame(
    gm.cookie,
    { title, kind: 'oneshot', recurrence: 'none', weekdays: [], startsAt: startsAt.toISOString() },
    true,
  );
}

const rows = () => db.select().from(channelDigests);
const internal = (path: string, body: object = {}) =>
  request(app).post(`/api/internal/telegram/channel${path}`).set('x-internal-key', key).send(body);

describe('weekly digest in the channel', () => {
  it('the slot: Monday 10:00–14:00 Kyiv, the week is its Monday', () => {
    expect(digestSlot(new Date('2026-12-14T08:00:00Z'))).toEqual({ week: '2026-12-14', due: true });
    expect(digestSlot(new Date('2026-12-14T07:59:00Z')).due).toBe(false);
    expect(digestSlot(new Date('2026-12-14T12:00:00Z')).due).toBe(false);
    // Неділя пізно ввечері за Києвом — ще попередній тиждень.
    expect(digestSlot(new Date('2026-12-13T21:00:00Z'))).toEqual({
      week: '2026-12-07',
      due: false,
    });
    // Понеділок 00:30 за Києвом — це ще неділя за UTC.
    expect(digestSlot(new Date('2026-12-13T22:30:00Z')).week).toBe('2026-12-14');
    // Улітку (UTC+3): 10:00 за Києвом — 07:00 UTC.
    expect(digestSlot(new Date('2027-06-14T07:00:00Z')).due).toBe(true);
  });

  it('no games — nothing queued; with a game — one row per week, once', async () => {
    expect(await queueChannelDigest(deps, MONDAY)).toBe(false);
    // Прихована майстром із пошуку гра добірку не створює.
    const gm = await h.userWithAge(30, 'gm_hidden');
    await h.createGame(
      gm.cookie,
      {
        title: 'Для своїх',
        kind: 'oneshot',
        recurrence: 'none',
        weekdays: [],
        startsAt: new Date(MONDAY.getTime() + 86_400_000).toISOString(),
        unlisted: true,
      },
      true,
    );
    expect(await queueChannelDigest(deps, MONDAY)).toBe(false);
    expect(await rows()).toEqual([]);
    await game('Ніч над Гаванню', new Date(MONDAY.getTime() + 86_400_000));
    expect(await queueChannelDigest(deps, new Date(MONDAY.getTime() - 3 * 3_600_000))).toBe(false);
    expect(await queueChannelDigest(deps, MONDAY)).toBe(true);
    expect(await queueChannelDigest(deps, MONDAY)).toBe(false);
    expect(await rows()).toHaveLength(1);
    expect((await rows())[0]).toMatchObject({ state: 'pending', chatId: '@nri_games' });
  });

  it('claim: picture and caption once under the lock; sent — posted', async () => {
    const id = await game('Ніч над Гаванню', new Date(MONDAY.getTime() + 86_400_000));
    await queueChannelDigest(deps, MONDAY);
    const item = await claimChannelDigest(deps, MONDAY);
    expect(item).not.toBeNull();
    expect(item!.chatId).toBe('@nri_games');
    expect(item!.caption).toMatch(/^Відкриті ігри на тиждень/);
    expect(item!.caption).toContain('Ніч над Гаванню');
    expect(item!.caption).toContain(`/games/${id}?utm_source=tg_digest`);
    const png = Buffer.from(item!.image!, 'base64');
    expect(png.readUInt32BE(16)).toBe(1080);
    expect(png.readUInt32BE(20)).toBe(1350);
    expect(await claimChannelDigest(deps, MONDAY)).toBeNull();
    await markChannelDigestSent(deps, item!.week, { messageId: 42 }, MONDAY);
    expect((await rows())[0]).toMatchObject({ state: 'posted', messageId: 42 });
    await expect(markChannelDigestSent(deps, item!.week, { messageId: 43 })).rejects.toThrow();
  });

  it('retry after a clear error; an unclear send is never repeated', async () => {
    await game('Гра', new Date(MONDAY.getTime() + 86_400_000));
    await queueChannelDigest(deps, MONDAY);
    const a = await claimChannelDigest(deps, MONDAY);
    await markChannelDigestFailed(deps, a!.week, { retryable: true, error: 'x' }, MONDAY);
    expect(await claimChannelDigest(deps, MONDAY)).toBeNull();
    const later = new Date(MONDAY.getTime() + 6 * 60_000);
    const b = await claimChannelDigest(deps, later);
    expect(b).not.toBeNull();
    await markChannelDigestFailed(deps, b!.week, { retryable: true, uncertain: true }, later);
    expect((await rows())[0]).toMatchObject({ state: 'failed' });
    expect(await claimChannelDigest(deps, new Date(later.getTime() + 3_600_000))).toBeNull();
  });

  it('a pending week left from before is dropped, not posted late', async () => {
    await game('Гра', new Date(MONDAY.getTime() + 86_400_000));
    await queueChannelDigest(deps, MONDAY);
    const nextWeek = new Date(MONDAY.getTime() + 7 * 86_400_000);
    expect(await claimChannelDigest(deps, nextWeek)).toBeNull();
    expect((await rows())[0]).toMatchObject({ state: 'failed', lastError: 'stale' });
  });

  it('turned off or no channel — nothing', async () => {
    const off = await testDeps({
      TELEGRAM_GAMES_CHANNEL_ID: '@nri_games',
      TELEGRAM_CHANNEL_DIGEST: 'off',
    });
    await game('Гра', new Date(MONDAY.getTime() + 86_400_000));
    expect(await queueChannelDigest(off, MONDAY)).toBe(false);
    await closeDeps(off);
  });

  it('internal API: key required; claim, sent, failed', async () => {
    await game('Гра', new Date(MONDAY.getTime() + 86_400_000));
    await db
      .insert(channelDigests)
      .values({ week: digestSlot(new Date()).week, chatId: '@nri_games' });
    expect((await request(app).post('/api/internal/telegram/channel/digest/claim')).status).toBe(
      401,
    );
    const res = await internal('/digest/claim');
    expect(res.status).toBe(200);
    // Сьогоднішній тиждень: гра поза вікном 7 днів від «зараз» — порожньо, рядок закрито.
    const week = digestSlot(new Date()).week;
    if (res.body.item) {
      expect((await internal(`/digest/${week}/sent`, { messageId: 7 })).status).toBe(204);
    } else {
      expect((await rows())[0]).toMatchObject({ state: 'failed', lastError: 'empty' });
    }
    expect((await internal('/digest/2026-1-1/sent', { messageId: 7 })).status).toBe(400);
    expect((await internal(`/digest/${week}/failed`, { retryable: 'x' })).status).toBe(400);
    const [row] = await db.select().from(channelDigests).where(eq(channelDigests.week, week));
    expect(row).toBeDefined();
  });
});

describe('caption', () => {
  const card = (id: number, title: string): GameCardDto =>
    ({
      id,
      title,
      format: id % 2 ? 'online' : 'offline',
      city: 'Львів',
      nextSessionAt: '2026-12-15T17:00:00.000Z',
    }) as GameCardDto;
  const range = { from: new Date('2026-12-14T08:00:00Z'), to: new Date('2026-12-21T08:00:00Z') };

  it('https: titles are links, the tail too; offsets point at the text', () => {
    const cards = [card(1, 'Ніч над Гаванню'), card(2, 'Вежа 🐉 на болоті')];
    const { caption, entities } = digestCaption({ ...range, cards }, 'https://ttrpg.example');
    expect(entities).toHaveLength(3);
    for (const e of entities.slice(0, 2)) {
      expect(['Ніч над Гаванню', 'Вежа 🐉 на болоті']).toContain(
        caption.slice(e.offset, e.offset + e.length),
      );
    }
    expect(entities[1]!.url).toBe('https://ttrpg.example/games/2?utm_source=tg_digest');
    const tail = entities[2]!;
    expect(caption.slice(tail.offset)).toBe('Усі 2 гри тижня й заявки — на сайті');
    expect(caption).toContain('онлайн');
    expect(caption).toContain('Львів');
    expect(caption).not.toContain('https://');
  });

  it('never longer than 1024; at most 7 games; long titles cut', () => {
    const cards = Array.from({ length: 30 }, (_, i) => card(i + 1, 'Д'.repeat(200) + i));
    const { caption, entities } = digestCaption({ ...range, cards }, 'https://ttrpg.example');
    expect(caption.length).toBeLessThanOrEqual(TELEGRAM_CAPTION_MAX);
    expect(entities.length).toBeLessThanOrEqual(8);
    expect(caption).toContain('…');
    expect(caption.endsWith('Усі 30 ігор тижня й заявки — на сайті')).toBe(true);
  });

  it('http (local): plain addresses, no entities; control characters removed', () => {
    const { caption, entities } = digestCaption(
      { ...range, cards: [card(1, 'Гра‮\nз переносом')] },
      'http://localhost:4200',
    );
    expect(entities).toEqual([]);
    expect(caption).toContain('• Гра з переносом');
    expect(caption).toContain('http://localhost:4200/games/1?utm_source=tg_digest');
    expect(caption).toContain('Усі ігри тижня: http://localhost:4200/games?utm_source=tg_digest');
  });
});
