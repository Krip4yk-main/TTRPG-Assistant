import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { createApp } from '../../src/app.js';
import {
  authIdentities,
  contentWarnings,
  gameApplications,
  gameMembers,
  games,
  gameTermChanges,
  notificationPrefs,
  notifications,
  telegramOutbox,
  users,
} from '../../src/db/schema/index.js';
import {
  runTermChangeNotices,
  TERM_CHANGES_EVERY_MS,
  TERM_CHANGES_JOB,
  TERM_HISTORY_MAX,
} from '../../src/games/term-changes.js';
import { registerJobs } from '../../src/jobs/index.js';
import { getHandler, getRecurring, resetRegistry } from '../../src/jobs/registry.js';
import { deleteAccount, eraseAccount } from '../../src/users/users.service.js';
import { closeDeps, DEADLOCK, failingDb, resetDb, testDeps } from '../helpers.js';
import { harness } from './fixtures.js';

const deps = await testDeps();
const { db, redis } = deps;
const app = createApp(deps);
const { userWithAge, call, createGame } = harness(deps, app);

const MIN = 60_000;
const start = Date.now();
const at = (min: number) => new Date(start + min * MIN);

beforeEach(async () => {
  await redis.flushdb();
  await resetDb(db);
});
afterAll(async () => {
  resetRegistry();
  await redis.flushdb();
  await closeDeps(deps);
});

async function setup() {
  const gm = await userWithAge(30, 'Gm');
  const player = await userWithAge(30, 'Player');
  const gameId = await createGame(gm.cookie, { priceUah: 100 }, true);
  await join(gameId, player.id, -60);
  return { gm, player, gameId };
}

const join = (gameId: number, userId: number, min: number) =>
  db.insert(gameMembers).values({ gameId, userId, joinedAt: at(min) });

/** PATCH майстра на хвилині `min`. */
async function edit(cookie: string, gameId: number, min: number, patch: object) {
  vi.setSystemTime(at(min));
  const res = await call('patch', `/api/games/${gameId}`, cookie, patch);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
}

const run = (min: number) => runTermChangeNotices(deps, at(min));
const pending = () => db.select().from(gameTermChanges);
const changes = async (userId: number) =>
  (
    await db
      .select()
      .from(notifications)
      .where(eq(notifications.userId, userId))
      .orderBy(notifications.id)
  )
    .filter((n) => n.type === 'game.terms_changed')
    .map((n) => n.payload.changedFields);

describe('накопичення правок', () => {
  it('одне сповіщення з полями після 10 хв тиші; майстру — ні; повтор не дублює', async () => {
    const { gm, player, gameId } = await setup();
    await edit(gm.cookie, gameId, 0, { priceUah: 200 });
    await edit(gm.cookie, gameId, 5, { address: 'вул. Нова, 2' });
    expect(await run(14)).toEqual([]);
    expect(await run(15.5)).toHaveLength(1);
    expect(await changes(player.id)).toEqual([['price', 'address']]);
    expect(await changes(gm.id)).toEqual([]);
    expect(await pending()).toEqual([]);
    expect(await run(16)).toEqual([]);
    const [n] = await db.select().from(notifications).where(eq(notifications.userId, player.id));
    expect(n).toMatchObject({ category: 'games', entityType: 'game', entityId: gameId });
    expect(n!.payload).toEqual({
      gameId,
      gameTitle: 'Прокляття Страда',
      changedFields: ['price', 'address'],
    });
  });

  it('безперервні правки не відкладають видачу далі 30 хв від першої', async () => {
    const { gm, player, gameId } = await setup();
    for (const m of [0, 8, 16, 24, 29]) {
      await edit(gm.cookie, gameId, m, { priceUah: 200 + m });
      expect(await run(m)).toEqual([]);
    }
    expect(await run(29.9)).toEqual([]);
    await run(30.1);
    expect(await changes(player.id)).toEqual([['price']]);
  });

  it('правка туди й назад — без сповіщення', async () => {
    const { gm, player, gameId } = await setup();
    await edit(gm.cookie, gameId, 0, { priceUah: 200, platform: 'Roll20' });
    await edit(gm.cookie, gameId, 3, { priceUah: 100, platform: 'Foundry' });
    await run(30);
    expect(await changes(player.id)).toEqual([]);
    expect(await pending()).toEqual([]);
  });

  it('кожне поле; перестановка посилань і правка решти полів — не зміна умов', async () => {
    const { gm, player, gameId } = await setup();
    const [a, b] = await db.select().from(contentWarnings).limit(2);
    const links = [
      { label: 'A', url: 'https://a.example/x' },
      { label: 'B', url: 'https://b.example/x' },
    ];
    await edit(gm.cookie, gameId, 0, {
      priceUah: null,
      address: 'вул. Нова, 2',
      platform: 'Roll20',
      channelLinks: links,
      contentWarningIds: [a!.id],
      ageRating: '16+',
      veils: { warningIds: [b!.id], custom: [] },
      safetyTools: ['x_card'],
    });
    await run(30);
    expect(await changes(player.id)).toEqual([
      [
        'price',
        'address',
        'platform',
        'channels',
        'warnings',
        'ageRating',
        'limits',
        'safetyTools',
      ],
    ]);
    await edit(gm.cookie, gameId, 60, {
      channelLinks: [...links].reverse(),
      title: 'Нова назва',
      description: 'Інший опис',
      maxPlayers: 6,
    });
    expect(await pending()).toEqual([]);
    await edit(gm.cookie, gameId, 70, { customWarnings: ['павуки'], city: 'Львів' });
    await run(80.5);
    expect((await changes(player.id))[1]).toEqual(['city', 'warnings']);
  });

  it('у базі немає попередніх значень: ні адреси, ні посилань', async () => {
    const { gm, gameId } = await setup();
    await edit(gm.cookie, gameId, 0, { address: 'вул. Нова, 2', channelLinks: [] });
    const stored = JSON.stringify(await pending());
    expect(stored).not.toContain('Таємна');
    expect(stored).not.toContain('Нова');
    expect(stored).not.toContain('discord');
  });

  it('відхилена правка нічого не накопичує', async () => {
    const { gm, gameId } = await setup();
    const res = await call('patch', `/api/games/${gameId}`, gm.cookie, {
      priceUah: 300,
      maxPlayers: 1,
      minPlayers: 5,
    });
    expect(res.status).toBe(400);
    expect(await pending()).toEqual([]);
  });

  it('чернетка не накопичує', async () => {
    const gm = await userWithAge(30, 'Gm');
    const gameId = await createGame(gm.cookie);
    await edit(gm.cookie, gameId, 0, { priceUah: 300 });
    expect(await pending()).toEqual([]);
  });

  it('після видачі починається нове накопичення', async () => {
    const { gm, player, gameId } = await setup();
    await edit(gm.cookie, gameId, 0, { priceUah: 200 });
    await run(10.5);
    await edit(gm.cookie, gameId, 11, { priceUah: 100 });
    await run(21.5);
    expect(await changes(player.id)).toEqual([['price'], ['price']]);
  });
});

describe('кому', () => {
  it('хто вступив після правки поля — про нього не дізнається; про пізнішу правку — так', async () => {
    const { gm, player, gameId } = await setup();
    const late = await userWithAge(30, 'Late');
    const latest = await userWithAge(30, 'Latest');
    await edit(gm.cookie, gameId, 0, { priceUah: 200 });
    await join(gameId, late.id, 1);
    await edit(gm.cookie, gameId, 2, { address: 'вул. Нова, 2' });
    await join(gameId, latest.id, 3);
    await run(30);
    expect(await changes(player.id)).toEqual([['price', 'address']]);
    expect(await changes(late.id)).toEqual([['address']]);
    expect(await changes(latest.id)).toEqual([]);
  });

  it('повернення значення: для кожного — порівняно з тим, що було за нього', async () => {
    // A → вступ → B → A: для новачка нічого не змінилось, для давнього — теж.
    const { gm, player, gameId } = await setup();
    const late = await userWithAge(30, 'Late');
    await edit(gm.cookie, gameId, 0, { priceUah: 200 });
    await join(gameId, late.id, 1);
    await edit(gm.cookie, gameId, 2, { priceUah: 300 });
    await edit(gm.cookie, gameId, 3, { priceUah: 200 });
    await run(30);
    expect(await changes(player.id)).toEqual([['price']]);
    expect(await changes(late.id)).toEqual([]);
    // A→B, вступ, B→A: новачок бачив B, тож для нього змінилось; для давнього — ні.
    const latest = await userWithAge(30, 'Latest');
    await edit(gm.cookie, gameId, 40, { priceUah: 500 });
    await join(gameId, latest.id, 41);
    await edit(gm.cookie, gameId, 42, { priceUah: 200 });
    await run(70);
    expect(await changes(player.id)).toEqual([['price']]);
    expect(await changes(latest.id)).toEqual([['price']]);
  });

  it('правки без нових людей історії не нарощують; межа записів', async () => {
    const { gm, player, gameId } = await setup();
    for (const m of [0, 1, 2, 3]) await edit(gm.cookie, gameId, m, { priceUah: 200 + m });
    expect((await pending())[0]!.history.price).toHaveLength(1);
    const full = Array.from({ length: TERM_HISTORY_MAX }, (_, i) => ({
      at: at(i / 100).toISOString(),
      before: 'x',
    }));
    await db.update(gameTermChanges).set({ history: { price: full } });
    const late = await userWithAge(30, 'Late');
    await join(gameId, late.id, 4);
    await edit(gm.cookie, gameId, 5, { priceUah: 900 });
    expect((await pending())[0]!.history.price).toHaveLength(TERM_HISTORY_MAX);
    await run(30);
    expect(await changes(player.id)).toEqual([['price']]);
  });

  describe('заявники', () => {
    const apply = async (gameId: number, userId: number, min: number, status = 'pending') => {
      const [res] = await db
        .insert(gameApplications)
        .values({
          gameId,
          userId,
          message: '',
          answers: [],
          questions: [],
          constraints: [],
          warningsAcceptedAt: at(min),
          createdAt: at(min),
          status: status as 'pending',
        })
        .$returningId();
      return res!.id;
    };
    const payloads = async (userId: number) =>
      (await db.select().from(notifications).where(eq(notifications.userId, userId))).map(
        (n) => n.payload,
      );

    it('заявка на розгляді — лише публічні поля й позначка заявника; учаснику — без позначки', async () => {
      const { gm, player, gameId } = await setup();
      const applicant = await userWithAge(30, 'Applicant');
      await apply(gameId, applicant.id, -30);
      await edit(gm.cookie, gameId, 0, {
        priceUah: 200,
        address: 'вул. Нова, 2',
        channelLinks: [],
      });
      await run(30);
      expect(await payloads(applicant.id)).toEqual([
        { gameId, gameTitle: 'Прокляття Страда', changedFields: ['price'], applicant: true },
      ]);
      expect(await payloads(player.id)).toEqual([
        { gameId, gameTitle: 'Прокляття Страда', changedFields: ['price', 'address', 'channels'] },
      ]);
      // Лише приватне — заявнику нічого.
      await edit(gm.cookie, gameId, 40, { address: 'вул. Третя, 3' });
      await run(70);
      expect(await payloads(applicant.id)).toHaveLength(1);
    });

    it('подався після правки — ні; далі правка, яку він застав, — так', async () => {
      const { gm, gameId } = await setup();
      const applicant = await userWithAge(30, 'Applicant');
      await edit(gm.cookie, gameId, 0, { priceUah: 200 });
      await apply(gameId, applicant.id, 2);
      await edit(gm.cookie, gameId, 4, { platform: 'Roll20', priceUah: 100 });
      await run(30);
      expect(await changes(applicant.id)).toEqual([['price', 'platform']]);
    });

    it('подався, потім прийнято: публічне — від заявки, приватне — від вступу', async () => {
      const { gm, gameId } = await setup();
      const p = await userWithAge(30, 'Accepted');
      const applicationId = await apply(gameId, p.id, -30, 'approved');
      await edit(gm.cookie, gameId, 0, { priceUah: 200, address: 'вул. Нова, 2' });
      await db.insert(gameMembers).values({ gameId, userId: p.id, applicationId, joinedAt: at(2) });
      await run(15);
      const [first] = await payloads(p.id);
      expect(first).toMatchObject({ changedFields: ['price'] });
      expect(first).not.toHaveProperty('applicant');
      await edit(gm.cookie, gameId, 40, { address: 'вул. Третя, 3' });
      await run(70);
      expect((await changes(p.id))[1]).toEqual(['address']);
    });

    it.each(['rejected', 'withdrawn', 'expired'])('%s — ні', async (status) => {
      const { gm, gameId } = await setup();
      const p = await userWithAge(30, 'P');
      await apply(gameId, p.id, -30, status);
      await edit(gm.cookie, gameId, 0, { priceUah: 200 });
      await run(30);
      expect(await changes(p.id)).toEqual([]);
    });

    it('забаненому й без віку — ні', async () => {
      const { gm, gameId } = await setup();
      const banned = await userWithAge(30, 'Banned');
      const young = await userWithAge(15, 'Young');
      for (const u of [banned, young]) await apply(gameId, u.id, -30);
      await db.update(users).set({ isBanned: true }).where(eq(users.id, banned.id));
      await db.update(games).set({ ageRating: '18+' }).where(eq(games.id, gameId));
      await edit(gm.cookie, gameId, 0, { priceUah: 200 });
      await run(30);
      for (const u of [banned, young]) expect(await changes(u.id)).toEqual([]);
    });
  });

  it('колишньому, забаненому й видаленому — ні', async () => {
    const { gm, gameId } = await setup();
    const left = await userWithAge(30, 'Left');
    const banned = await userWithAge(30, 'Banned');
    const gone = await userWithAge(30, 'Gone');
    await db
      .insert(gameMembers)
      .values({ gameId, userId: left.id, joinedAt: at(-60), leftAt: at(1), leftReason: 'left' });
    for (const u of [banned, gone]) await join(gameId, u.id, -60);
    await edit(gm.cookie, gameId, 0, { priceUah: 200 });
    await db.update(users).set({ isBanned: true }).where(eq(users.id, banned.id));
    await db.update(users).set({ status: 'deleted' }).where(eq(users.id, gone.id));
    await run(30);
    for (const u of [left, banned, gone]) expect(await changes(u.id)).toEqual([]);
  });

  it('хто не проходить вікової позначки — лише про неї (решти він не бачить)', async () => {
    const { gm, player, gameId } = await setup();
    await db.update(users).set({ birthDate: null }).where(eq(users.id, player.id));
    await db.update(games).set({ ageRating: '16+' }).where(eq(games.id, gameId));
    await edit(gm.cookie, gameId, 0, { priceUah: 200 });
    await run(30);
    expect(await changes(player.id)).toEqual([]);
    await edit(gm.cookie, gameId, 40, { priceUah: 100 });
    await db.update(games).set({ ageRating: '18+' }).where(eq(games.id, gameId));
    const [row] = await pending();
    await db.update(gameTermChanges).set({
      history: { ...row!.history, ageRating: [{ at: at(40).toISOString(), before: 'x' }] },
    });
    await run(60);
    expect(await changes(player.id)).toEqual([['ageRating']]);
  });

  it('завершена чи скасована гра — мовчки; на паузі — так', async () => {
    const { gm, player, gameId } = await setup();
    for (const status of ['finished', 'cancelled'] as const) {
      await edit(gm.cookie, gameId, 0, { priceUah: 200 });
      await db.update(games).set({ status }).where(eq(games.id, gameId));
      await run(30);
      expect(await changes(player.id)).toEqual([]);
      expect(await pending()).toEqual([]);
      await db.update(games).set({ status: 'started', priceUah: 100 }).where(eq(games.id, gameId));
    }
    await db.update(games).set({ status: 'paused' }).where(eq(games.id, gameId));
    await edit(gm.cookie, gameId, 60, { priceUah: 200 });
    await run(90);
    expect(await changes(player.id)).toEqual([['price']]);
  });

  it('Telegram: за категорією «Ігри»', async () => {
    const { gm, player, gameId } = await setup();
    const muted = await userWithAge(30, 'Muted');
    await join(gameId, muted.id, -60);
    for (const [u, subject] of [
      [player, '11'],
      [muted, '22'],
    ] as const) {
      await db.insert(authIdentities).values({ userId: u.id, provider: 'telegram', subject });
    }
    await db
      .insert(notificationPrefs)
      .values({ userId: muted.id, telegram: { games: false }, reminderOffsets: [60] });
    await edit(gm.cookie, gameId, 0, { address: 'вул. Нова, 2' });
    await run(30);
    const sent = await db.select().from(telegramOutbox);
    expect(sent.map((r) => [r.userId, r.kind])).toEqual([[player.id, 'game.terms_changed']]);
    expect(JSON.stringify(sent[0]!.params)).not.toContain('Нова');
    expect(await changes(muted.id)).toEqual([['address']]);
  });
});

describe('видалення й збої', () => {
  it.each([
    ['видалення', deleteAccount],
    ['стирання', eraseAccount],
  ] as const)('%s акаунта майстра прибирає накопичене', async (_name, remove) => {
    const { gm, player, gameId } = await setup();
    await edit(gm.cookie, gameId, 0, { address: 'вул. Нова, 2' });
    await remove(deps, gm.id);
    expect(await pending()).toEqual([]);
    await run(30);
    expect(await changes(player.id)).toEqual([]);
  });

  it('видалення гри прибирає накопичене', async () => {
    const { gm, gameId } = await setup();
    await edit(gm.cookie, gameId, 0, { priceUah: 200 });
    await db.delete(games).where(eq(games.id, gameId));
    expect(await pending()).toEqual([]);
  });

  it('тимчасовий збій: інша гра видана, ця лишилась на повтор', async () => {
    const { gm, player, gameId } = await setup();
    const other = await createGame(gm.cookie, {}, true);
    await join(other, player.id, -60);
    await edit(gm.cookie, gameId, 0, { priceUah: 200 });
    await edit(gm.cookie, other, 1, { priceUah: 200 });
    await expect(
      runTermChangeNotices({ ...deps, db: failingDb(db, DEADLOCK, 1) }, at(30)),
    ).rejects.toThrow();
    expect((await pending()).map((r) => r.gameId)).toEqual([gameId]);
    await run(31);
    expect(await changes(player.id)).toEqual([['price'], ['price']]);
  });

  it('постійний збій не займає черги', async () => {
    const { gm, gameId } = await setup();
    await edit(gm.cookie, gameId, 0, { priceUah: 200 });
    await runTermChangeNotices({ ...deps, db: failingDb(db, new Error('bad'), 1) }, at(30));
    expect(await pending()).toEqual([]);
  });

  it('паралельні прогони — одне сповіщення', async () => {
    const { gm, player, gameId } = await setup();
    await edit(gm.cookie, gameId, 0, { priceUah: 200 });
    await Promise.all([run(30), run(30)]);
    expect(await changes(player.id)).toEqual([['price']]);
  });

  it('задача зареєстрована щохвилини', () => {
    registerJobs();
    expect(getHandler(TERM_CHANGES_JOB)).toBeDefined();
    expect(getRecurring(TERM_CHANGES_JOB)).toEqual({ everyMs: TERM_CHANGES_EVERY_MS });
  });
});
