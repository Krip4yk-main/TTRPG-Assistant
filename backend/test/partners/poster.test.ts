import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { createApp } from '../../src/app.js';
import {
  moderationLog,
  partnerEvents,
  partners,
  partnerships,
  posterPosts,
  users,
} from '../../src/db/schema/index.js';
import { todayKyiv } from '../../src/partners/partners.service.js';
import {
  claimPosterPost,
  markPosterPostSent,
  posterPostText,
} from '../../src/partners/poster.service.js';
import { closeDeps, resetDb, testDeps } from '../helpers.js';
import { harness } from '../games/fixtures.js';

const deps = await testDeps({ TELEGRAM_GAMES_CHANNEL_ID: '@nri_games' });
const { db, redis } = deps;
const app = createApp(deps);
const { userWithAge, call } = harness(deps, app);
const DAY = 86_400_000;
const day = (offset: number) => todayKyiv(new Date(Date.now() + offset * DAY));

beforeEach(async () => {
  await redis.flushdb();
  await resetDb(db);
});
afterAll(async () => {
  await redis.flushdb();
  await closeDeps(deps);
});

async function person(nick: string, role: 'user' | 'admin' = 'user') {
  const u = await userWithAge(30, nick);
  if (role !== 'user') await db.update(users).set({ role }).where(eq(users.id, u.id));
  return u;
}

async function partner(
  name: string,
  ownerId: number,
  opts: { live?: boolean; endsOn?: string } = {},
) {
  const [p] = await db
    .insert(partners)
    .values({ name, kind: 'event', city: 'Київ', ownerUserId: ownerId })
    .$returningId();
  await db.insert(partnerships).values({
    partnerId: p!.id,
    type: 'poster',
    status: opts.live === false ? 'draft' : 'active',
    startsOn: day(-1),
    endsOn: opts.endsOn ?? null,
  });
  return p!.id;
}

const event = (date: string, title = 'Турнір') => ({
  title,
  date,
  startTime: '18:30',
  place: 'вул. Сонячна, 1',
  url: 'https://example.com/tournament',
});

describe('poster', () => {
  it('the owner adds and deletes events; others get 404; past dates and dead partnership refused', async () => {
    const owner = await person('powner');
    const other = await person('pother');
    const id = await partner('Гільдія', owner.id);
    const added = await call('post', `/api/clubs/${id}/poster`, owner.cookie, event(day(2)));
    expect(added.status).toBe(200);
    expect(added.body).toMatchObject({ live: true, items: [{ title: 'Турнір', date: day(2) }] });
    expect((await call('get', `/api/clubs/${id}/poster`, other.cookie)).status).toBe(404);
    expect(
      (await call('post', `/api/clubs/${id}/poster`, other.cookie, event(day(2)))).status,
    ).toBe(404);
    const past = await call('post', `/api/clubs/${id}/poster`, owner.cookie, event(day(-1)));
    expect(past.status).toBe(400);
    const http = await call('post', `/api/clubs/${id}/poster`, owner.cookie, {
      ...event(day(3)),
      url: 'http://example.com',
    });
    expect(http.status).toBe(400);
    const eventId = added.body.items[0].id;
    const del = await call('delete', `/api/clubs/${id}/poster/${eventId}`, owner.cookie);
    expect(del.body.items).toEqual([]);

    const dead = await partner('Сплячий', owner.id, { live: false });
    const r = await call('post', `/api/clubs/${dead}/poster`, owner.cookie, event(day(2)));
    expect(r.status).toBe(400);
    expect((await call('get', `/api/clubs/${dead}/poster`, owner.cookie)).body.live).toBe(false);
  });

  it('public poster: only live partners, not past the partnership end, sorted by time', async () => {
    const owner = await person('powner2');
    const a = await partner('Альфа', owner.id, { endsOn: day(5) });
    const b = await partner('Бета', owner.id);
    await call('post', `/api/clubs/${a}/poster`, owner.cookie, event(day(3), 'Пізніше'));
    await call('post', `/api/clubs/${b}/poster`, owner.cookie, event(day(1), 'Раніше'));
    // Останній день співпраці — можна; день після — ні.
    await call('post', `/api/clubs/${a}/poster`, owner.cookie, event(day(5), 'Останній день'));
    expect((await call('post', `/api/clubs/${a}/poster`, owner.cookie, event(day(6)))).status).toBe(
      400,
    );
    const res = await call('get', '/api/poster');
    expect(res.status).toBe(200);
    expect(res.body.items.map((i: { title: string }) => i.title)).toEqual([
      'Раніше',
      'Пізніше',
      'Останній день',
    ]);
    expect(res.body.items[0]).toMatchObject({
      kind: 'partner_event',
      partner: { name: 'Бета', city: 'Київ' },
      url: 'https://example.com/tournament',
    });
    await db.update(partnerships).set({ status: 'paused' }).where(eq(partnerships.partnerId, b));
    const after = await call('get', '/api/poster');
    expect(after.body.items.map((i: { title: string }) => i.title)).toEqual([
      'Пізніше',
      'Останній день',
    ]);
  });

  it('admin publishes the weekly post once; the bot claims it; the log records it', async () => {
    const owner = await person('powner3');
    const admin = await person('padmin', 'admin');
    const user = await person('puser');
    const id = await partner('Гільдія', owner.id);
    expect((await call('get', '/api/admin/poster-post', user.cookie)).status).toBe(403);
    const empty = await call('get', '/api/admin/poster-post', admin.cookie);
    expect(empty.body).toMatchObject({ channel: true, count: 0, state: null });
    expect((await call('post', '/api/admin/poster-post', admin.cookie)).status).toBe(400);

    await call('post', `/api/clubs/${id}/poster`, owner.cookie, event(day(1), 'Турнір тижня'));
    await call('post', `/api/clubs/${id}/poster`, owner.cookie, event(day(10), 'Далеко'));
    const draft = await call('get', '/api/admin/poster-post', admin.cookie);
    expect(draft.body.count).toBe(1);
    expect(draft.body.text).toContain('Турнір тижня');
    expect(draft.body.text).not.toContain('Далеко');
    // Сам по собі допис не йде: без кнопки бот нічого не отримує.
    expect(await claimPosterPost(deps)).toBeNull();

    const pub = await call('post', '/api/admin/poster-post', admin.cookie);
    expect(pub.status).toBe(200);
    expect(pub.body.state).toBe('pending');
    expect((await call('post', '/api/admin/poster-post', admin.cookie)).status).toBe(400);
    const item = await claimPosterPost(deps);
    expect(item).toMatchObject({ chatId: '@nri_games' });
    expect(item!.image).toBeUndefined();
    expect(item!.caption).toContain('Турнір тижня');
    expect(await claimPosterPost(deps)).toBeNull();
    await markPosterPostSent(deps, item!.week, { messageId: 77 });
    const [row] = await db.select().from(posterPosts);
    expect(row).toMatchObject({ state: 'posted', messageId: 77 });
    const log = await db
      .select()
      .from(moderationLog)
      .where(eq(moderationLog.action, 'poster.publish'));
    expect(log).toHaveLength(1);
  });

  it('a failed post may be published again; a started event today is gone', async () => {
    const owner = await person('powner4');
    const admin = await person('padmin4', 'admin');
    const id = await partner('Гільдія', owner.id);
    await call('post', `/api/clubs/${id}/poster`, owner.cookie, event(day(1), 'Завтра'));
    await call('post', '/api/admin/poster-post', admin.cookie);
    await db.update(posterPosts).set({ state: 'failed' });
    const again = await call('post', '/api/admin/poster-post', admin.cookie);
    expect(again.status).toBe(200);
    expect(again.body.state).toBe('pending');
    await db.insert(partnerEvents).values({
      partnerId: id,
      title: 'Ранкова',
      date: day(0),
      startTime: '00:00',
    });
    const res = await call('get', '/api/poster');
    expect(res.body.items.map((i: { title: string }) => i.title)).toEqual(['Завтра']);
  });

  it('post text keeps within Telegram limits and links titles on https', () => {
    const items = Array.from({ length: 80 }, (_, i) => ({
      kind: 'partner_event' as const,
      id: i + 1,
      date: day(1),
      startTime: '19:00',
      durationMinutes: null,
      title: `Подія номер ${i} з довгою назвою, щоб текст ріс`,
      description: '',
      place: '',
      url: null,
      partner: { id: 1, name: 'Гільдія гравців', city: 'Київ' },
    }));
    const { text, entities } = posterPostText(items, 'https://nri.example.com');
    expect(text.length).toBeLessThanOrEqual(4096);
    expect(text).toMatch(/і ще \d+ — на сайті/);
    expect(text.endsWith('Уся афіша — на сайті')).toBe(true);
    const first = entities[0]!;
    expect(text.slice(first.offset, first.offset + first.length)).toBe(items[0]!.title);
  });
});
