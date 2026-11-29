import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { PLAYER_UPCOMING_MAX, type PlayerArchiveDto, type PlayerGamesDto } from '@nri/shared';
import { createApp } from '../../src/app.js';
import {
  gameMembers,
  games,
  gameSessions,
  hiddenProfileGames,
  sessionRsvp,
  users,
} from '../../src/db/schema/index.js';
import { deleteAccount } from '../../src/users/users.service.js';
import { closeDeps, resetDb, testDeps } from '../helpers.js';
import { bornYearsAgo, harness } from '../games/fixtures.js';

const deps = await testDeps();
const { db, redis } = deps;
const app = createApp(deps);
const { userWithAge, call, catalogIds } = harness(deps, app);

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
// Одна точка відліку: тестовий годинник іде.
const BASE = Math.floor(Date.now() / 1000) * 1000;
const inMs = (ms: number) => new Date(BASE + ms);
const URL = '/api/me/player-games';

type User = Awaited<ReturnType<typeof userWithAge>>;
let gm: User;
let me: User;

beforeEach(async () => {
  await redis.flushdb();
  await resetDb(db);
  gm = await userWithAge(30, 'Gm');
  me = await userWithAge(30, 'Me');
});
afterAll(async () => {
  await redis.flushdb();
  await closeDeps(deps);
});

async function game(patch: Partial<typeof games.$inferInsert> = {}): Promise<number> {
  const [r] = await db
    .insert(games)
    .values({
      gmUserId: gm.id,
      title: 'Гра',
      description: '',
      ...(await catalogIds()),
      format: 'online',
      kind: 'campaign',
      address: 'вул. Таємна, 1',
      startsAt: inMs(60 * DAY),
      durationMinutes: 120,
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

async function join(gameId: number, leftAt: Date | null = null): Promise<void> {
  await db
    .insert(gameMembers)
    .values({ gameId, userId: me.id, leftAt, leftReason: leftAt ? 'left' : null });
}

async function session(
  gameId: number,
  startsAt: Date,
  patch: Partial<typeof gameSessions.$inferInsert> = {},
): Promise<number> {
  const [r] = await db
    .insert(gameSessions)
    .values({ gameId, startsAt, durationMinutes: 120, origin: 'manual', ...patch })
    .$returningId();
  return r!.id;
}

async function load(): Promise<PlayerGamesDto> {
  const res = await call('get', URL, me.cookie);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body as PlayerGamesDto;
}
const archive = async (query = ''): Promise<PlayerArchiveDto> => {
  const res = await call('get', `${URL}/archive${query}`, me.cookie);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body as PlayerArchiveDto;
};
const sessionIds = (d: PlayerGamesDto) => d.upcoming.map((u) => u.session.id);
const currentIds = (d: PlayerGamesDto) => d.current.map((g) => g.id);
const archiveIds = (d: PlayerArchiveDto) => d.items.map((i) => i.game.id);

describe('GET /api/me/player-games', () => {
  it('гість — 401; без ігор — порожні списки; кривий курсор — 400', async () => {
    expect((await call('get', URL)).status).toBe(401);
    expect((await call('get', `${URL}/archive`)).status).toBe(401);
    expect(await load()).toEqual({
      upcoming: [],
      current: [],
      archive: { items: [], nextCursor: null },
    });
    expect((await call('get', `${URL}/archive?cursor=x`, me.cookie)).status).toBe(400);
  });

  it('найближчі сесії: RSVP і вікно; без минулих, скасованих, чужих і своїх як майстра', async () => {
    const g = await game({ title: 'Моя', safetyTools: ['x_card'] });
    await join(g);
    const later = await session(g, inMs(3 * DAY));
    const soon = await session(g, inMs(DAY), { startWindowMinutes: 60 });
    const running = await session(g, inMs(-HOUR));
    // Вікно ще триває: почалось 11 год тому, вікно 12 год.
    const openWindow = await session(g, inMs(-11 * HOUR), { startWindowMinutes: 720 });
    await session(g, inMs(-3 * HOUR));
    await session(g, inMs(2 * DAY), { status: 'cancelled' });
    await session(g, inMs(-HOUR / 2), { status: 'done' });
    await db.insert(sessionRsvp).values([
      { sessionId: soon, userId: me.id, status: 'going' },
      { sessionId: later, userId: gm.id, status: 'not_going' },
    ]);
    await session(await game(), inMs(DAY));
    const own = await game({ gmUserId: me.id });
    await join(own);
    await session(own, inMs(DAY));

    const d = await load();
    expect(sessionIds(d)).toEqual([openWindow, running, soon, later]);
    expect(d.upcoming[2]).toMatchObject({
      session: {
        gameId: g,
        myRsvp: 'going',
        startWindowMinutes: 60,
        rsvpSummary: null,
        xCard: true,
      },
      game: { id: g, title: 'Моя', gm: { nickname: 'Gm' }, timezone: 'Europe/Kyiv' },
    });
    expect(d.upcoming[3]!.session.myRsvp).toBeNull();
    expect(JSON.stringify(d)).not.toContain('Таємна');
    expect(currentIds(d)).toEqual([g]);
  });

  it('не більше ніж PLAYER_UPCOMING_MAX найближчих сесій', async () => {
    const g = await game();
    await join(g);
    for (let i = PLAYER_UPCOMING_MAX + 1; i >= 1; i--) await session(g, inMs(i * DAY));
    const d = await load();
    expect(d.upcoming).toHaveLength(PLAYER_UPCOMING_MAX);
    expect(d.upcoming[0]!.session.startsAt).toBe(inMs(DAY).toISOString());
  });

  it('поточні: набір, йде, пауза — за найближчою сесією; пауза без сесій у кінці', async () => {
    const paused = await game({ status: 'paused', pausedAt: new Date(), pauseReason: 'vacation' });
    const far = await game({ status: 'started' });
    const near = await game({ startsAt: inMs(2 * DAY) });
    for (const g of [paused, far, near]) await join(g);
    await session(paused, inMs(DAY));
    const d = await load();
    expect(currentIds(d)).toEqual([near, far, paused]);
    expect(d.current[2]).toMatchObject({ status: 'paused', nextSessionAt: null });
    expect(d.upcoming).toEqual([]);
    expect(d.archive.items).toEqual([]);
  });

  it('колишній учасник — лише архів із публічною карткою; повернувся — знову поточна', async () => {
    const g = await game({ status: 'started' });
    await join(g, inMs(-DAY));
    await session(g, inMs(DAY));
    const d = await load();
    expect(d.upcoming).toEqual([]);
    expect(d.current).toEqual([]);
    expect(d.archive.items).toHaveLength(1);
    expect(d.archive.items[0]).toMatchObject({
      former: true,
      endedAt: inMs(-DAY).toISOString(),
      game: { id: g, status: 'started' },
    });
    // Рівно те, що показує історія власного профілю.
    const profile = await call('get', `/api/users/${me.publicId}`, me.cookie);
    expect(d.archive.items[0]!.game).toEqual(profile.body.gamesAsPlayer[0]);
    for (const key of ['address', 'channelLinks', 'pauseReason']) {
      expect(d.archive.items[0]!.game).not.toHaveProperty(key);
    }

    await join(g);
    const back = await load();
    expect(currentIds(back)).toEqual([g]);
    expect(back.upcoming).toHaveLength(1);
    expect(back.archive.items).toEqual([]);
  });

  it('архів: завершені, скасовані, закриті адміністрацією, сховані з профілю; без чернеток', async () => {
    const finished = await game({ status: 'finished', finishedAt: inMs(-3 * DAY) });
    const closed = await game({
      status: 'cancelled',
      cancelledAt: inMs(-2 * DAY),
      closedByAdmin: true,
    });
    const left = await game({ status: 'cancelled', cancelledAt: inMs(-HOUR) });
    const draft = await game({ status: 'cancelled', publishedAt: null });
    for (const g of [finished, closed, draft]) await join(g);
    await join(left, inMs(-4 * DAY));
    await join(left, inMs(-5 * DAY));
    await db.insert(hiddenProfileGames).values({ userId: me.id, gameId: finished });
    await session(closed, inMs(DAY));
    const d = await load();
    expect(archiveIds(d.archive)).toEqual([closed, finished, left]);
    expect(d.archive.items.map((i) => i.former)).toEqual([false, false, true]);
    expect(d.archive.items[2]!.endedAt).toBe(inMs(-4 * DAY).toISOString());
    expect(d.upcoming).toEqual([]);
    expect(d.current).toEqual([]);
  });

  it('«мертва» гра лишається учаснику', async () => {
    const g = await game({ deadAt: new Date() });
    await join(g);
    const s = await session(g, inMs(DAY));
    const d = await load();
    expect(currentIds(d)).toEqual([g]);
    expect(sessionIds(d)).toEqual([s]);
  });

  it('майстер видалив акаунт — гра в архіві без імені', async () => {
    const g = await game();
    await join(g);
    await session(g, inMs(DAY));
    await deleteAccount(deps, gm.id);
    const d = await load();
    expect(d.upcoming).toEqual([]);
    expect(d.current).toEqual([]);
    expect(d.archive.items[0]).toMatchObject({
      former: false,
      game: { id: g, status: 'cancelled', gm: { nickname: null, avatarUrl: null } },
    });
  });

  it('вік змінився: гра — лише назва, сесій не видно', async () => {
    const g = await game({ ageRating: '18+', city: 'Київ' });
    const old = await game({ ageRating: '18+', status: 'finished', finishedAt: inMs(-DAY) });
    await join(g);
    await join(old);
    await session(g, inMs(DAY));
    expect((await load()).upcoming).toHaveLength(1);
    await db
      .update(users)
      .set({ birthDate: bornYearsAgo(16) })
      .where(eq(users.id, me.id));
    const d = await load();
    expect(d.upcoming).toEqual([]);
    const keys = ['ageRating', 'gm', 'id', 'restricted', 'title'];
    expect(Object.keys(d.current[0]!).sort()).toEqual(keys);
    expect(Object.keys(d.archive.items[0]!.game).sort()).toEqual(keys);
  });

  it('архів сторінками без повторів і пропусків за однакового часу', async () => {
    const all: number[] = [];
    for (let i = 0; i < 25; i++) {
      const g = await game({ status: 'finished', finishedAt: inMs(-DAY * (1 + (i % 2))) });
      await join(g);
      all.push(g);
    }
    // Мілісекунди виходу не губляться в курсорі.
    const ms = await game();
    await join(ms, new Date(inMs(-DAY).getTime() + 123));
    const first = (await load()).archive;
    expect(first.items).toHaveLength(20);
    expect(first.items[0]!.game.id).toBe(ms);
    const one = await archive('?limit=1');
    const rest = await archive(`?limit=100&cursor=${one.nextCursor}`);
    expect([...archiveIds(one), ...archiveIds(rest)].sort((a, b) => a - b)).toEqual([...all, ms]);
    expect(rest.nextCursor).toBeNull();
    const second = await archive(`?cursor=${first.nextCursor}`);
    expect(archiveIds(second)).toEqual(archiveIds(rest).slice(19));
  });
});
