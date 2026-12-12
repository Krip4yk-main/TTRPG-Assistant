import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { eq } from 'drizzle-orm';
import type { ChannelPostItem } from '@nri/shared';
import { createApp } from '../../src/app.js';
import {
  channelPosts,
  events,
  gameMembers,
  games,
  sanctions,
  textAlerts,
  users,
} from '../../src/db/schema/index.js';
import { registerJobs } from '../../src/jobs/index.js';
import { getHandler, getRecurring, resetRegistry } from '../../src/jobs/registry.js';
import { checkField, gameTexts } from '../../src/text-guard/texts.js';
import {
  CHANNEL_LOCK_MS,
  CHANNEL_MAX_ATTEMPTS,
  CHANNEL_RECONCILE_EVERY_MS,
  CHANNEL_RECONCILE_JOB,
  CHANNEL_DAILY_POSTS,
  CHANNEL_REMOVAL_REVIVE_MS,
  CHANNEL_REPOST_MS,
  CHANNEL_REVIVE_MS,
  CHANNEL_SEATS_EVERY_MS,
  CHANNEL_UNREACHABLE_MS,
  claimChannelPosts,
  DAILY_LIMIT,
  markChannelFailed,
  markChannelSent,
  OUTCOME_UNKNOWN,
  reconcileChannelPosts,
} from '../../src/telegram-channel/channel.service.js';
import { deleteAccount, eraseAccount } from '../../src/users/users.service.js';
import { harness } from '../games/fixtures.js';
import { closeDeps, createUser, resetDb, testDeps } from '../helpers.js';

const CHAT = '@nri_games';
const deps = await testDeps({ TELEGRAM_GAMES_CHANNEL_ID: CHAT });
const offDeps = await testDeps();
const { db, redis } = deps;
const app = createApp(deps);
const offApp = createApp({ ...offDeps, db, redis });
const { userWithAge, call, createGame } = harness(deps, app);

beforeEach(async () => {
  await redis.flushdb();
  await resetDb(db);
});
afterAll(async () => {
  await redis.flushdb();
  await closeDeps(offDeps);
  await closeDeps(deps);
});

const plus = (ms: number, from = new Date()) => new Date(from.getTime() + ms);
const row = async (id: number) =>
  (await db.select().from(channelPosts).where(eq(channelPosts.gameId, id)))[0];
const claim = (now?: Date, limit = 10) => claimChannelPosts(deps, { limit }, now);

async function published(patch: Record<string, unknown> = {}) {
  const gm = await userWithAge(30);
  const id = await createGame(gm.cookie, { showInChannel: true, ...patch }, true);
  return { gm, id };
}

/** Увесь допис вікової гри. */
const shortText = (id: number, rating: string) =>
  [
    'Прокляття Страда',
    rating,
    'Деталі — на сайті, після входу',
    '',
    `${deps.env.PUBLIC_BASE_URL}/games/${id}?utm_source=tg`,
  ].join('\n');

/** Опубліковано в каналі з `messageId` 100 + id. */
async function posted(patch: Record<string, unknown> = {}) {
  const g = await published(patch);
  const [item] = await claim();
  expect(item).toMatchObject({ gameId: g.id, action: 'send', chatId: CHAT, messageId: null });
  await markChannelSent(deps, g.id, { action: 'send', messageId: 100 + g.id });
  return { ...g, messageId: 100 + g.id, text: item!.text };
}

describe('згода майстра', () => {
  it('за замовчуванням вимкнено; PATCH без поля її не міняє; копія — вимкнено', async () => {
    const gm = await userWithAge(30);
    const id = await createGame(gm.cookie);
    expect((await call('get', `/api/games/${id}`, gm.cookie)).body.showInChannel).toBe(false);
    await call('patch', `/api/games/${id}`, gm.cookie, { showInChannel: true });
    const res = await call('patch', `/api/games/${id}`, gm.cookie, { title: 'Інша' });
    expect(res.body.showInChannel).toBe(true);
    const copy = await call('post', `/api/games/${id}/clone`, gm.cookie);
    expect(copy.status).toBe(201);
    expect(copy.body.showInChannel).toBe(false);
  });

  it('міняє лише майстер; бачить (і стан допису) — теж лише він', async () => {
    const { gm, id } = await posted();
    const other = await userWithAge(30);
    await db.insert(gameMembers).values({ gameId: id, userId: other.id });
    const patched = await call('patch', `/api/games/${id}`, other.cookie, {
      showInChannel: false,
    });
    expect(patched.status).toBe(403);
    const own = (await call('get', `/api/games/${id}`, gm.cookie)).body;
    expect(own.showInChannel).toBe(true);
    expect(own.channelPost).toEqual({
      state: 'posted',
      url: `https://t.me/nri_games/${100 + id}`,
    });
    for (const cookie of [other.cookie, undefined]) {
      const body = (await call('get', `/api/games/${id}`, cookie)).body;
      expect('showInChannel' in body || 'channelPost' in body).toBe(false);
    }
  });

  it('канал не налаштовано: 409 лише на спробу ввімкнути', async () => {
    const off = harness(deps, offApp);
    const gm = await userWithAge(30);
    const created = await off.call(
      'post',
      '/api/games',
      gm.cookie,
      await off.validGame({ showInChannel: true }),
    );
    expect(created.status).toBe(409);
    expect(created.body.error.code).toBe('CHANNEL_DISABLED');
    const id = await off.createGame(gm.cookie, { showInChannel: false });
    const on = await off.call('patch', `/api/games/${id}`, gm.cookie, { showInChannel: true });
    expect(on.body.error.code).toBe('CHANNEL_DISABLED');
    // Канал вимкнули після згоди: правка з тим самим значенням і вимкнення проходять.
    await db.update(games).set({ showInChannel: true }).where(eq(games.id, id));
    for (const v of [true, false]) {
      const res = await off.call('patch', `/api/games/${id}`, gm.cookie, { showInChannel: v });
      expect(res.status).toBe(200);
      expect(res.body.showInChannel).toBe(v);
    }
    expect(await row(id)).toBeUndefined();
  });

  it('канал не налаштовано: звірення й видача порожні', async () => {
    const { id } = await published();
    await db.delete(channelPosts);
    await reconcileChannelPosts({ ...offDeps, db });
    expect(await row(id)).toBeUndefined();
    await reconcileChannelPosts(deps);
    expect(await claimChannelPosts({ ...offDeps, db }, {})).toEqual([]);
  });

  it('public-config: ознака й посилання', async () => {
    const on = await request(app).get('/api/public-config');
    expect(on.body).toMatchObject({
      gamesChannelEnabled: true,
      gamesChannelUrl: 'https://t.me/nri_games',
    });
    const off = await request(offApp).get('/api/public-config');
    expect(off.body).toMatchObject({ gamesChannelEnabled: false, gamesChannelUrl: null });
  });
});

describe('що публікується', () => {
  it('публікація зі згодою → одразу в черзі; текст — гостьові поля й публічна адреса', async () => {
    const { id } = await published();
    expect(await row(id)).toMatchObject({ state: 'pending', dirty: true, messageId: null });
    const [item] = await claim();
    expect(item!.text).toContain('Прокляття Страда');
    expect(item!.text.endsWith(`${deps.env.PUBLIC_BASE_URL}/games/${id}?utm_source=tg`)).toBe(true);
    for (const secret of ['Таємна', 'discord', 'Готичний жах']) {
      expect(item!.text).not.toContain(secret);
    }
  });

  it('згода на вже опубліковану гру — теж; чернетка — ні', async () => {
    const gm = await userWithAge(30);
    const id = await createGame(gm.cookie, {}, true);
    const draft = await createGame(gm.cookie, { showInChannel: true });
    expect(await row(id)).toBeUndefined();
    await call('patch', `/api/games/${id}`, gm.cookie, { showInChannel: true });
    await reconcileChannelPosts(deps);
    expect((await claim()).map((i) => i.gameId)).toEqual([id]);
    expect(await row(draft)).toBeUndefined();
  });

  it('періодичне звірення знаходить гру, про яку не сказав жоден запис', async () => {
    const { id } = await published();
    await db.delete(channelPosts);
    await reconcileChannelPosts(deps);
    expect(await row(id)).toMatchObject({ state: 'pending', dirty: true });
  });

  it.each(['16+', '18+', '21+'])('%s — короткий допис без деталей', async (ageRating) => {
    const { id } = await published({ ageRating });
    await reconcileChannelPosts(deps);
    const [item] = await claim();
    expect(item!.text).toBe(shortText(id, ageRating));
  });

  it('повна гра — нового допису немає, з’явилось місце — є', async () => {
    const gm = await userWithAge(30);
    const id = await createGame(gm.cookie, { maxPlayers: 2 }, true);
    const members = [await createUser(db), await createUser(db)];
    await db.insert(gameMembers).values(members.map((m) => ({ gameId: id, userId: m.id })));
    await call('patch', `/api/games/${id}`, gm.cookie, { showInChannel: true });
    expect(await claim()).toEqual([]);
    await db.delete(gameMembers).where(eq(gameMembers.userId, members[0]!.id));
    await reconcileChannelPosts(deps);
    expect(await claim()).toHaveLength(1);
  });

  it('скасована до публікації в каналі — не з’являється', async () => {
    const { gm, id } = await published();
    await call('post', `/api/games/${id}/cancel`, gm.cookie);
    expect(await claim()).toEqual([]);
    expect(await row(id)).toMatchObject({ state: 'removed', dirty: false });
  });

  it('вік піднято, поки рядок чекав і звірення не було, — видача дає вже короткий текст', async () => {
    const { id } = await published();
    await db.update(games).set({ ageRating: '18+' }).where(eq(games.id, id));
    const [item] = await claim();
    expect(item).toMatchObject({ action: 'send', text: shortText(id, '18+') });
  });
});

it('https-сайт: завдання публікації й правки несуть гіперпосилання, прибирання — ні', async () => {
  const site = { ...deps, env: { ...deps.env, PUBLIC_BASE_URL: 'https://nri.example' } };
  const { gm, id, messageId } = await posted();
  const url = `https://nri.example/games/${id}?utm_source=tg`;
  await reconcileChannelPosts(site);
  const [edit] = await claimChannelPosts(site, {});
  expect(edit).toMatchObject({ action: 'edit', linked: { url } });
  await markChannelSent(site, id, { action: 'edit', messageId });
  await call('patch', `/api/games/${id}`, gm.cookie, { showInChannel: false });
  const [gone] = await claimChannelPosts(site, {});
  expect(gone).toMatchObject({ action: 'delete' });
  expect(gone!.linked).toBeUndefined();
  const next = await published();
  const [send] = await claimChannelPosts(site, {});
  expect(send).toMatchObject({
    action: 'send',
    linked: { url: `https://nri.example/games/${next.id}?utm_source=tg` },
  });
});

describe('оновлення допису', () => {
  const edited = async (id: number, now?: Date) => {
    const [item] = await claim(now);
    expect(item).toMatchObject({ gameId: id, action: 'edit', messageId: 100 + id });
    return item!.text;
  };

  it('без змін — нічого', async () => {
    const { id } = await posted();
    await reconcileChannelPosts(deps);
    expect(await claim()).toEqual([]);
    expect(await row(id)).toMatchObject({ state: 'posted', dirty: false, attempts: 0 });
  });

  it('вік піднято через PATCH → короткий текст одразу, попри 10 хв місць; знято → повний', async () => {
    const { gm, id, messageId, text } = await posted();
    const report = () => markChannelSent(deps, id, { action: 'edit', messageId });
    const age = (ageRating: string) => call('patch', `/api/games/${id}`, gm.cookie, { ageRating });
    for (const rating of ['16+', '18+']) {
      await age(rating);
      expect(await edited(id)).toBe(shortText(id, rating));
      await report();
    }
    // Місця короткого допису не міняють.
    await db.insert(gameMembers).values({ gameId: id, userId: (await createUser(db)).id });
    await reconcileChannelPosts(deps);
    expect(await claim(plus(CHANNEL_SEATS_EVERY_MS + 1000))).toEqual([]);
    await db.delete(gameMembers).where(eq(gameMembers.gameId, id));
    await age('none');
    expect(await edited(id)).toBe(text);
    await report();
    expect(await claim()).toEqual([]);
  });

  it('вік піднято, поки бот публікував повний текст, — після звіту одразу правка', async () => {
    const { id } = await published();
    const [item] = await claim();
    expect(item!.text).not.toBe(shortText(id, '16+'));
    await db.update(games).set({ ageRating: '16+' }).where(eq(games.id, id));
    await markChannelSent(deps, id, { action: 'send', messageId: 100 + id });
    expect(await edited(id)).toBe(shortText(id, '16+'));
  });

  it('правка назви → редагування одразу, після звіту — чисто', async () => {
    const { gm, id, messageId } = await posted();
    await call('patch', `/api/games/${id}`, gm.cookie, { title: 'Нова назва' });
    expect(await edited(id)).toContain('Нова назва');
    await markChannelSent(deps, id, { action: 'edit', messageId });
    expect(await row(id)).toMatchObject({ dirty: false, lockedUntil: null, attempts: 0 });
    expect(await claim()).toEqual([]);
  });

  it.each([
    ['start', 'Набір закрито'],
    ['cancel', 'Гру скасовано'],
    ['pause', 'Гра на паузі'],
  ])('%s → «%s»', async (action, first) => {
    const { gm, id } = await posted();
    const body = action === 'pause' ? { reason: 'vacation' } : undefined;
    expect((await call('post', `/api/games/${id}/${action}`, gm.cookie, body)).status).toBe(200);
    expect((await edited(id)).split('\n')[0]).toBe(first);
  });

  it('лише місця — не частіше разу на 10 хв; інша зміна — одразу й з новими місцями', async () => {
    const { gm, id, messageId } = await posted();
    const member = await createUser(db);
    await db.insert(gameMembers).values({ gameId: id, userId: member.id });
    await reconcileChannelPosts(deps);
    expect(await row(id)).toMatchObject({ dirty: true, state: 'posted' });
    expect(await claim()).toEqual([]);
    // Повторне звірення строку не пересуває.
    const due = (await row(id))!.nextTryAt;
    await reconcileChannelPosts(deps, plus(60_000));
    expect((await row(id))!.nextTryAt).toEqual(due);
    expect(await edited(id, plus(CHANNEL_SEATS_EVERY_MS))).toContain('Вільних місць: 4 з 5');
    await markChannelSent(deps, id, { action: 'edit', messageId });

    const second = await createUser(db);
    await db.insert(gameMembers).values({ gameId: id, userId: second.id });
    await reconcileChannelPosts(deps);
    expect(await claim()).toEqual([]);
    await call('patch', `/api/games/${id}`, gm.cookie, { priceUah: 300 });
    const text = await edited(id);
    expect(text).toContain('300 грн');
    expect(text).toContain('Вільних місць: 3 з 5');
  });

  it('зміна під час роботи бота не губиться', async () => {
    const { gm, id, messageId } = await posted();
    await call('patch', `/api/games/${id}`, gm.cookie, { title: 'Перша' });
    expect(await edited(id)).toContain('Перша');
    await call('patch', `/api/games/${id}`, gm.cookie, { title: 'Друга' });
    expect(await claim()).toEqual([]);
    await markChannelSent(deps, id, { action: 'edit', messageId });
    expect(await edited(id)).toContain('Друга');
  });
});

describe('прибирання', () => {
  const removed = async (id: number) => {
    await reconcileChannelPosts(deps);
    const [item, ...rest] = await claim();
    expect(rest).toEqual([]);
    expect(item).toEqual({
      gameId: id,
      chatId: CHAT,
      action: 'delete',
      messageId: 100 + id,
      text: 'Оголошення прибрано',
      // Допис звітовано без вигляду (старий бот) — текстовий.
      kind: 'text',
    } satisfies ChannelPostItem);
    await markChannelSent(deps, id, { action: 'delete', messageId: 100 + id });
    expect(await row(id)).toMatchObject({ state: 'removed', messageId: null, dirty: false });
    await reconcileChannelPosts(deps);
    expect(await claim()).toEqual([]);
  };
  const setGame = (id: number, patch: Partial<typeof games.$inferInsert>) =>
    db.update(games).set(patch).where(eq(games.id, id));

  it('знято згоду', async () => {
    const { gm, id } = await posted();
    const res = await call('patch', `/api/games/${id}`, gm.cookie, { showInChannel: false });
    expect(res.body.channelPost.state).toBe('removing');
    await removed(id);
  });

  it.each(['paused', 'cancelled'] as const)(
    'вікова гра більше не набирає (%s): стану гість не бачить',
    async (status) => {
      const { id } = await posted({ ageRating: '16+' });
      await setGame(id, { status });
      await removed(id);
    },
  );

  it('вікова гра знову набирає — новий допис не раніше ніж за годину', async () => {
    const { id } = await posted({ ageRating: '16+' });
    await setGame(id, { status: 'paused' });
    await removed(id);
    await setGame(id, { status: 'recruiting' });
    await reconcileChannelPosts(deps);
    expect(await claim()).toEqual([]);
    const [item] = await claim(plus(CHANNEL_REPOST_MS + 1000));
    expect(item).toMatchObject({ action: 'send', text: shortText(id, '16+') });
  });

  it('повний допис гри, що вже не набирає, з піднятим віком прибирається', async () => {
    const { id } = await posted();
    await setGame(id, { status: 'cancelled', ageRating: '16+' });
    await removed(id);
  });

  it('закрито адміністрацією', async () => {
    const { id } = await posted();
    await setGame(id, { status: 'cancelled', closedByAdmin: true });
    await removed(id);
  });

  it('«мертва»', async () => {
    const { id } = await posted();
    await setGame(id, { deadAt: new Date() });
    await removed(id);
  });

  it('майстра заблоковано', async () => {
    const { gm, id } = await posted();
    await db.update(users).set({ isBanned: true }).where(eq(users.id, gm.id));
    await removed(id);
  });

  it.each([
    ['soft', deleteAccount],
    ['erase', eraseAccount],
  ])('майстра видалено (%s)', async (_mode, remove) => {
    const { gm, id } = await posted();
    await remove(deps, gm.id);
    await removed(id);
  });

  it('санкція no_paid_create: платна зникає, безкоштовна лишається', async () => {
    const paid = await posted({ priceUah: 100 });
    await db.insert(sanctions).values({
      userId: paid.gm.id,
      type: 'no_paid_create',
      reason: 'тест',
      startsAt: plus(-60_000),
      endsAt: null,
    });
    const free = await createGame(paid.gm.cookie, { showInChannel: true }, true);
    await reconcileChannelPosts(deps);
    const items = await claim();
    expect(items.map((i) => [i.gameId, i.action]).sort()).toEqual([
      [paid.id, 'delete'],
      [free, 'send'],
    ]);
  });

  it('чинна тривога block — прибирається; хибна чи знята — ні; підозрілий текст — ні', async () => {
    const { gm, id } = await posted();
    const title = 'Набираем игроков, будем играть каждую неделю, приходите, будет весело';
    await setGame(id, { title });
    const [g] = await db.select().from(games).where(eq(games.id, id));
    expect(checkField('title', gameTexts(g!).title).verdict).toBe('block');
    const alert = {
      userId: gm.id,
      source: 'game' as const,
      entityId: id,
      field: 'title' as const,
      text: title,
      textHash: 'a'.repeat(64),
      reasons: [],
    };
    await db.insert(textAlerts).values({ ...alert, adminState: 'false_alarm' });
    await reconcileChannelPosts(deps);
    expect((await row(id))!.state).toBe('posted');
    await db.update(textAlerts).set({ adminState: 'open', supersededAt: new Date() });
    await reconcileChannelPosts(deps);
    expect((await row(id))!.state).toBe('posted');
    // Тривога є, але поле, про яке вона, не заборонене.
    await db.update(textAlerts).set({ supersededAt: null, field: 'description' });
    await reconcileChannelPosts(deps);
    expect((await row(id))!.state).toBe('posted');
    await db.update(textAlerts).set({ field: 'title' });
    await removed(id);
  });

  it('згоду повернули — новий допис не раніше години після попереднього', async () => {
    const { gm, id } = await posted();
    await call('patch', `/api/games/${id}`, gm.cookie, { showInChannel: false });
    await removed(id);
    await call('patch', `/api/games/${id}`, gm.cookie, { showInChannel: true });
    expect(await claim()).toEqual([]);
    const [again] = await claim(plus(CHANNEL_REPOST_MS));
    expect(again).toMatchObject({ action: 'send', messageId: null });
  });

  it('згоду зняли під час публікації — після звіту допис одразу йде на видалення', async () => {
    const { gm, id } = await published();
    expect(await claim()).toHaveLength(1);
    await call('patch', `/api/games/${id}`, gm.cookie, { showInChannel: false });
    // Виданий рядок чекає звіту: звірення його не чіпає.
    expect(await row(id)).toMatchObject({ state: 'pending', lastAction: 'send' });
    expect(await claim()).toEqual([]);
    await markChannelSent(deps, id, { action: 'send', messageId: 100 + id });
    await removed(id);
  });

  it('згоду повернули до видалення — лишається редагування', async () => {
    const { gm, id } = await posted();
    await call('patch', `/api/games/${id}`, gm.cookie, { showInChannel: false });
    await call('patch', `/api/games/${id}`, gm.cookie, { showInChannel: true });
    expect(await claim()).toEqual([]);
    expect(await row(id)).toMatchObject({ state: 'posted', dirty: false });
  });

  it('допис у старому каналі прибирається там само', async () => {
    const { id } = await posted();
    const moved = { ...deps, env: { ...deps.env, TELEGRAM_GAMES_CHANNEL_ID: '@new_channel' } };
    await setGame(id, { showInChannel: false });
    await reconcileChannelPosts(moved);
    expect(await claimChannelPosts(moved, {})).toMatchObject([{ action: 'delete', chatId: CHAT }]);
  });

  it('обхід обмежений: заборонене — поза чергою, решта — по колу', async () => {
    const a = await posted();
    const b = await posted();
    const c = await posted();
    await setGame(a.id, { title: 'А2' });
    await setGame(b.id, { title: 'Б2' });
    await setGame(c.id, { showInChannel: false });
    await db.update(channelPosts).set({ checkedAt: null });
    await reconcileChannelPosts(deps, new Date(), 1);
    const dirty = async () =>
      (await db.select().from(channelPosts).where(eq(channelPosts.dirty, true)))
        .map((r) => r.gameId)
        .sort();
    expect(await dirty()).toEqual([a.id, c.id].sort());
    await reconcileChannelPosts(deps, plus(1), 1);
    expect(await dirty()).toEqual([a.id, b.id, c.id].sort());
  });
});

describe('закрита гра, тексти й склад', () => {
  it.each(['finish', 'cancel'])('%s: майстер може лише зняти показ', async (action) => {
    const { gm, id } = await posted();
    if (action === 'finish') await call('post', `/api/games/${id}/start`, gm.cookie);
    expect((await call('post', `/api/games/${id}/${action}`, gm.cookie)).status).toBe(200);
    const updatedAt = (await db.select().from(games).where(eq(games.id, id)))[0]!.updatedAt;
    for (const body of [
      { showInChannel: true },
      { title: 'Інша' },
      { showInChannel: false, title: 'Інша' },
      {},
    ]) {
      expect((await call('patch', `/api/games/${id}`, gm.cookie, body)).status).toBe(409);
    }
    const other = await userWithAge(30);
    const alien = await call('patch', `/api/games/${id}`, other.cookie, { showInChannel: false });
    expect(alien.status).toBe(403);
    const res = await call('patch', `/api/games/${id}`, gm.cookie, { showInChannel: false });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ showInChannel: false, channelPost: { state: 'removing' } });
    expect((await db.select().from(games).where(eq(games.id, id)))[0]!.updatedAt).toEqual(
      updatedAt,
    );
    expect(await claim()).toMatchObject([{ gameId: id, action: 'delete' }]);
    // Повтор нічого не міняє — без другої події.
    const updates = async () =>
      (await db.select().from(events)).filter((e) => e.type === 'game.updated').length;
    const before = await updates();
    const again = await call('patch', `/api/games/${id}`, gm.cookie, { showInChannel: false });
    expect(again.status).toBe(200);
    expect(await updates()).toBe(before);
  });

  it('посилання в назві: не публікується, майстер бачить причину; прибрав — публікується', async () => {
    const { gm, id } = await published({ title: 'Грай на evil.com' });
    expect(await claim()).toEqual([]);
    const own = (await call('get', `/api/games/${id}`, gm.cookie)).body;
    expect(own.channelPost).toEqual({ state: 'blocked', reason: 'links', url: null });
    await call('patch', `/api/games/${id}`, gm.cookie, { title: 'Гра №2' });
    expect(await claim()).toMatchObject([{ action: 'send' }]);
  });

  it('посилання з’явилось у назві опублікованої — допис прибирається з причиною', async () => {
    const { gm, id } = await posted();
    const res = await call('patch', `/api/games/${id}`, gm.cookie, { title: 'Пиши @evil' });
    expect(res.body.channelPost).toMatchObject({ state: 'removing', reason: 'links' });
    expect(await claim()).toMatchObject([{ action: 'delete' }]);
  });

  it('без згоди чи з вимкненим каналом причини немає', async () => {
    const gm = await userWithAge(30);
    const id = await createGame(gm.cookie, { title: 'evil.com' }, true);
    expect((await call('get', `/api/games/${id}`, gm.cookie)).body.channelPost).toBeNull();
    await db.update(games).set({ showInChannel: true }).where(eq(games.id, id));
    const off = harness(deps, offApp);
    expect((await off.call('get', `/api/games/${id}`, gm.cookie)).body.channelPost).toBeNull();
  });

  it('вступ, вихід, виключення й бан учасника — звірення одразу', async () => {
    const { gm, id, messageId } = await posted();
    const dirty = async () => (await row(id))!.dirty;
    /** Бот відредагував: далі рядок чистий. */
    const settle = async () => {
      expect(await dirty()).toBe(true);
      expect(await claim(plus(CHANNEL_SEATS_EVERY_MS + 60_000))).toHaveLength(1);
      await markChannelSent(deps, id, { action: 'edit', messageId });
      expect(await dirty()).toBe(false);
    };
    const join = async () => {
      const p = await userWithAge(30);
      const body = { warningsAccepted: true, answers: [] };
      const app = await call('post', `/api/games/${id}/applications`, p.cookie, body);
      expect(app.status).toBe(201);
      const res = await call('post', `/api/applications/${app.body.id}/approve`, gm.cookie);
      expect(res.status).toBe(200);
      await settle();
      return p;
    };
    const a = await join();
    const note = { noteForGm: 'Змінились обставини, перепрошую' };
    expect((await call('post', `/api/games/${id}/leave`, a.cookie, note)).status).toBeLessThan(300);
    await settle();
    for (const action of ['kick', 'ban']) {
      const p = await join();
      const res = await call('post', `/api/games/${id}/members/${p.publicId}/${action}`, gm.cookie);
      expect(res.status).toBeLessThan(300);
      await settle();
    }
  });

  it('видалення акаунта майстра — допис одразу йде на прибирання', async () => {
    const { gm, id } = await posted();
    await deleteAccount(deps, gm.id);
    expect(await row(id)).toMatchObject({ state: 'removing', dirty: true });
  });

  it('багато закритих ігор не затримують тих, що тривають', async () => {
    const closed = await posted();
    await db.update(games).set({ status: 'finished' }).where(eq(games.id, closed.id));
    const open = await posted();
    await db.update(games).set({ title: 'Нова' }).where(eq(games.id, open.id));
    await db
      .update(channelPosts)
      .set({ checkedAt: null })
      .where(eq(channelPosts.gameId, closed.id));
    await db
      .update(channelPosts)
      .set({ checkedAt: plus(0) })
      .where(eq(channelPosts.gameId, open.id));
    await reconcileChannelPosts(deps, new Date(), 1);
    expect((await row(open.id))!.dirty).toBe(true);
    expect((await row(closed.id))!.dirty).toBe(true);
  });
});

describe('видача й звіти', () => {
  it('лише з внутрішнім ключем; маршрути', async () => {
    const { id } = await published();
    const post = (path: string, body: object, key = deps.env.INTERNAL_API_KEY) =>
      request(app)
        .post(`/api/internal/telegram/channel${path}`)
        .set('X-Internal-Key', key)
        .send(body);
    expect((await post('/claim', {}, 'x'.repeat(38))).status).toBe(401);
    const res = await post('/claim', { limit: 3 });
    expect(res.status).toBe(200);
    expect(res.body.items).toHaveLength(1);
    expect((await post(`/${id}/sent`, { action: 'send' })).status).toBe(400);
    expect((await post(`/${id}/sent`, { action: 'send', messageId: 5 })).status).toBe(204);
    expect((await post('/999999/sent', { action: 'send', messageId: 5 })).status).toBe(404);
    expect((await post('/999999/failed', { action: 'send', retryable: true })).status).toBe(404);
    expect((await row(id))!.messageId).toBe(5);
  });

  it('два боти не отримують той самий рядок', async () => {
    await published();
    await published();
    await published();
    const both = (await Promise.all([claim(), claim(), claim()])).flat();
    expect(both.map((i) => i.gameId).sort()).toEqual(
      [...new Set(both.map((i) => i.gameId))].sort(),
    );
    expect(both).toHaveLength(3);
    expect(await claim()).toEqual([]);
  });

  it('публікація без звіту: лок сплив — повтору немає ніколи, доки майстер не перевимкне', async () => {
    const { gm, id } = await published();
    expect(await claim()).toHaveLength(1);
    expect(await claim(plus(CHANNEL_LOCK_MS + 1000))).toEqual([]);
    expect(await row(id)).toMatchObject({ state: 'failed', lastError: OUTCOME_UNKNOWN });
    const later = plus(2 * CHANNEL_REVIVE_MS);
    await reconcileChannelPosts(deps, later);
    expect(await claim(later)).toEqual([]);
    const own = await call('get', `/api/games/${id}`, gm.cookie);
    expect(own.body.channelPost).toEqual({ state: 'failed', reason: 'unknown', url: null });
    // Згоду знято — позначка лишається: допис може бути в каналі.
    const off = await call('patch', `/api/games/${id}`, gm.cookie, { showInChannel: false });
    expect(off.body.channelPost).toEqual({ state: 'failed', reason: 'unknown', url: null });
    expect(await row(id)).toMatchObject({ state: 'removed', dirty: false });
    await reconcileChannelPosts(deps, later);
    expect((await row(id))!.lastError).toBe(OUTCOME_UNKNOWN);
    await call('patch', `/api/games/${id}`, gm.cookie, { showInChannel: true });
    expect(await claim()).toHaveLength(1);
  });

  it('запізнілий звіт про публікацію зберігає допис', async () => {
    const { id } = await published();
    await claim();
    await claim(plus(CHANNEL_LOCK_MS + 1000));
    await markChannelSent(deps, id, { action: 'send', messageId: 77 });
    expect(await row(id)).toMatchObject({ state: 'posted', messageId: 77 });
    // Текст, який має Telegram, невідомий — одне редагування.
    expect(await claim(plus(CHANNEL_SEATS_EVERY_MS))).toMatchObject([
      { action: 'edit', messageId: 77 },
    ]);
  });

  it('редагування без звіту — видається знову, після 5 видач — failed, за добу — знову', async () => {
    const { gm, id } = await posted();
    await call('patch', `/api/games/${id}`, gm.cookie, { title: 'Нова' });
    let now = new Date();
    for (let i = 0; i < CHANNEL_MAX_ATTEMPTS; i++) {
      expect(await claim(now)).toMatchObject([{ action: 'edit' }]);
      now = plus(CHANNEL_LOCK_MS + 1000, now);
    }
    expect(await claim(now)).toEqual([]);
    expect(await row(id)).toMatchObject({ state: 'failed', dirty: false });
    await reconcileChannelPosts(deps, now);
    expect(await claim(now)).toEqual([]);
    now = plus(CHANNEL_REVIVE_MS + 1000, now);
    await reconcileChannelPosts(deps, now);
    expect(await claim(now)).toMatchObject([{ action: 'edit' }]);
  });

  it('тимчасова помилка: повтор із затримкою, звірення її не скорочує; далі — failed', async () => {
    const { id } = await published();
    let now = new Date();
    for (let i = 1; i <= CHANNEL_MAX_ATTEMPTS; i++) {
      expect(await claim(now)).toHaveLength(1);
      await markChannelFailed(deps, id, { action: 'send', retryable: true, error: 'e' }, now);
      await reconcileChannelPosts(deps, now);
      expect(await claim(now)).toEqual([]);
      now = plus(10 * 60_000, now);
    }
    expect(await row(id)).toMatchObject({ state: 'failed', lastError: 'e' });
    await reconcileChannelPosts(deps, now);
    expect(await claim(now)).toEqual([]);
    now = plus(CHANNEL_REVIVE_MS, now);
    await reconcileChannelPosts(deps, now);
    expect(await claim(now)).toHaveLength(1);
  });

  it('не вдалося правити, а показувати вже не можна — видалення без очікування доби', async () => {
    const { gm, id } = await posted();
    await call('patch', `/api/games/${id}`, gm.cookie, { title: 'Нова' });
    await claim();
    await markChannelFailed(deps, id, { action: 'edit', retryable: false });
    expect((await row(id))!.state).toBe('failed');
    await call('patch', `/api/games/${id}`, gm.cookie, { showInChannel: false });
    expect(await claim()).toMatchObject([{ action: 'delete' }]);
    await markChannelFailed(deps, id, { action: 'delete', retryable: false });
    await reconcileChannelPosts(deps);
    expect(await claim()).toEqual([]);
    const later = plus(CHANNEL_REMOVAL_REVIVE_MS + 1000);
    await reconcileChannelPosts(deps, later);
    expect(await claim(later)).toMatchObject([{ action: 'delete' }]);
  });

  it.each([
    ['вікова', '16+', CHANNEL_REMOVAL_REVIVE_MS],
    ['звичайна', 'none', CHANNEL_REVIVE_MS],
  ])('правка не вдалась (%s): коли знову', async (_name, ageRating, ms) => {
    const { gm, id } = await posted();
    await call('patch', `/api/games/${id}`, gm.cookie, { title: 'Нова', ageRating });
    const now = new Date();
    expect(await claim(now)).toMatchObject([{ action: 'edit' }]);
    await markChannelFailed(deps, id, { action: 'edit', retryable: false }, now);
    const at = async (d: Date) => {
      await reconcileChannelPosts(deps, d);
      return claim(d);
    };
    expect(await at(plus(ms - 60_000, now))).toEqual([]);
    expect(await at(plus(ms + 1000, now))).toMatchObject([{ action: 'edit' }]);
  });

  it('правка вікової гри без звіту (лок сплив): знову за годину', async () => {
    const { id } = await posted();
    await db.update(games).set({ ageRating: '18+' }).where(eq(games.id, id));
    await reconcileChannelPosts(deps);
    let now = new Date();
    for (let i = 0; i < CHANNEL_MAX_ATTEMPTS; i++) {
      expect(await claim(now)).toMatchObject([{ action: 'edit', text: shortText(id, '18+') }]);
      now = plus(CHANNEL_LOCK_MS + 1000, now);
    }
    expect(await claim(now)).toEqual([]);
    now = plus(CHANNEL_REMOVAL_REVIVE_MS + 1000, now);
    await reconcileChannelPosts(deps, now);
    expect(await claim(now)).toMatchObject([{ action: 'edit' }]);
  });

  it('новий текст посеред повторів не успадковує витрачених спроб; час повтору — той самий', async () => {
    const { gm, id } = await posted();
    await call('patch', `/api/games/${id}`, gm.cookie, { title: 'Нова' });
    let now = new Date();
    for (let i = 1; i < CHANNEL_MAX_ATTEMPTS; i++) {
      expect(await claim(now)).toHaveLength(1);
      await markChannelFailed(deps, id, { action: 'edit', retryable: true, error: 'e' }, now);
      now = plus(10 * 60_000, now);
    }
    const before = (await row(id))!;
    expect(before.attempts).toBe(CHANNEL_MAX_ATTEMPTS - 1);
    await call('patch', `/api/games/${id}`, gm.cookie, { ageRating: '16+' });
    expect(await row(id)).toMatchObject({ attempts: 0, nextTryAt: before.nextTryAt, dirty: true });
    await claim(now);
    await markChannelFailed(deps, id, { action: 'edit', retryable: true, error: 'e' }, now);
    expect(await row(id)).toMatchObject({ dirty: true, state: 'posted', attempts: 1 });
  });

  it('429: спроба не рахується, повтор не раніше retry_after', async () => {
    const { id } = await published();
    await claim();
    await markChannelFailed(deps, id, {
      action: 'send',
      retryable: true,
      rateLimited: true,
      retryAfterSec: 40,
    });
    expect((await row(id))!.attempts).toBe(0);
    await reconcileChannelPosts(deps);
    expect(await claim(plus(30_000))).toEqual([]);
    expect(await claim(plus(41_000))).toHaveLength(1);
  });

  it('канал недосяжний: інші дописи теж чекають', async () => {
    const a = await published();
    await published();
    const [first] = await claim(undefined, 1);
    expect(first!.gameId).toBe(a.id);
    await markChannelFailed(deps, a.id, {
      action: 'send',
      retryable: true,
      channelUnreachable: true,
    });
    await reconcileChannelPosts(deps);
    expect(await claim(plus(CHANNEL_UNREACHABLE_MS - 5000))).toEqual([]);
    expect(await claim(plus(CHANNEL_UNREACHABLE_MS + 5000))).toHaveLength(2);
  });

  it('допису вже немає: новий — лише якщо гра ще набирає, і не раніше години', async () => {
    const open = await posted();
    await call('patch', `/api/games/${open.id}`, open.gm.cookie, { title: 'Нова' });
    await claim();
    await markChannelFailed(deps, open.id, { action: 'edit', retryable: false, messageGone: true });
    expect(await row(open.id)).toMatchObject({ state: 'pending', messageId: null, dirty: true });
    expect(await claim()).toEqual([]);
    expect(await claim(plus(CHANNEL_REPOST_MS))).toMatchObject([{ action: 'send' }]);

    await resetDb(db);
    const closed = await posted();
    await call('post', `/api/games/${closed.id}/cancel`, closed.gm.cookie);
    await claim();
    await markChannelFailed(deps, closed.id, {
      action: 'edit',
      retryable: false,
      messageGone: true,
    });
    expect(await row(closed.id)).toMatchObject({ state: 'removed', dirty: false });
  });

  it('недосяжний старий канал не затримує нового', async () => {
    const a = await posted();
    const b = await published();
    const moved = { ...deps, env: { ...deps.env, TELEGRAM_GAMES_CHANNEL_ID: '@new_channel' } };
    await db.update(games).set({ showInChannel: false }).where(eq(games.id, a.id));
    await reconcileChannelPosts(moved);
    const [item] = await claimChannelPosts(moved, { limit: 1 });
    const [other] = await claimChannelPosts(moved, { limit: 1 });
    expect([item!.gameId, other!.gameId].sort()).toEqual([a.id, b.id].sort());
    await markChannelFailed(moved, b.id, { action: 'send', retryable: true, rateLimited: true });
    await markChannelFailed(moved, a.id, {
      action: 'delete',
      retryable: true,
      channelUnreachable: true,
    });
    expect(await claimChannelPosts(moved, {}, plus(5000))).toMatchObject([
      { gameId: b.id, chatId: '@new_channel' },
    ]);
  });

  it('канал змінили: гра, що набирає, публікується в новому; закрита лишається в старому', async () => {
    const open = await posted();
    const closed = await posted();
    await call('post', `/api/games/${closed.id}/cancel`, closed.gm.cookie);
    const moved = { ...deps, env: { ...deps.env, TELEGRAM_GAMES_CHANNEL_ID: '@new_channel' } };
    await reconcileChannelPosts(moved);
    const items = await claimChannelPosts(moved, {});
    expect(items.sort((x, y) => x.gameId - y.gameId)).toMatchObject([
      { gameId: open.id, action: 'send', chatId: '@new_channel', messageId: null },
      { gameId: closed.id, action: 'edit', chatId: CHAT, messageId: 100 + closed.id },
    ]);
  });

  it('запізнілий звіт «не вийшло» знімає невідомість: публікація повертається в чергу', async () => {
    const { gm, id } = await published();
    await claim();
    const now = plus(CHANNEL_LOCK_MS + 1000);
    await claim(now);
    expect((await row(id))!.lastError).toBe(OUTCOME_UNKNOWN);
    await markChannelFailed(deps, id, { action: 'send', retryable: true, error: 'e' }, now);
    expect(await row(id)).toMatchObject({ state: 'pending', dirty: true, dayPosts: 0 });
    expect(await claim(plus(10 * 60_000, now))).toHaveLength(1);
    // Те саме, коли згоду вже знято: лишається просто «немає».
    await claim(plus(CHANNEL_LOCK_MS + 11 * 60_000, now));
    await call('patch', `/api/games/${id}`, gm.cookie, { showInChannel: false });
    await markChannelFailed(deps, id, { action: 'send', retryable: false });
    expect(await row(id)).toMatchObject({ state: 'removed', lastError: null, dirty: false });
  });

  it('після невдачі новий текст — нова спроба без очікування доби; лише місця — ні', async () => {
    const { gm, id } = await posted();
    await call('patch', `/api/games/${id}`, gm.cookie, { title: 'Нова' });
    await claim();
    await markChannelFailed(deps, id, { action: 'edit', retryable: false });
    const member = await createUser(db);
    await db.insert(gameMembers).values({ gameId: id, userId: member.id });
    await reconcileChannelPosts(deps);
    expect(await claim()).toEqual([]);
    const own = (await call('get', `/api/games/${id}`, gm.cookie)).body.channelPost;
    expect(own).toMatchObject({ state: 'failed', reason: 'error' });
    await call('patch', `/api/games/${id}`, gm.cookie, { title: 'Ще новіша' });
    expect(await claim()).toMatchObject([{ action: 'edit' }]);
  });

  it('не більше 5 нових дописів майстра за добу, зокрема двома ботами й повторами', async () => {
    const gm = await userWithAge(30);
    const ids: number[] = [];
    for (let i = 0; i <= CHANNEL_DAILY_POSTS; i++) {
      ids.push(await createGame(gm.cookie, { showInChannel: true, title: `Гра №${i}` }, true));
    }
    const other = await published();
    const sent = (await Promise.all([claim(undefined, 4), claim(undefined, 4)])).flat();
    const own = sent.filter((i) => i.gameId !== other.id);
    expect(own).toHaveLength(CHANNEL_DAILY_POSTS);
    expect(sent).toHaveLength(CHANNEL_DAILY_POSTS + 1);
    const [late] = ids.filter((id) => !sent.some((i) => i.gameId === id));
    const dto = async () => (await call('get', `/api/games/${late}`, gm.cookie)).body.channelPost;
    expect(await dto()).toEqual({ state: 'pending', reason: 'limit', url: null });
    await reconcileChannelPosts(deps);
    expect(await claim()).toEqual([]);
    for (const i of own) {
      await markChannelSent(deps, i.gameId, { action: 'send', messageId: 100 + i.gameId });
    }
    // Доба — календарна за Києвом: TEST_NOW — 12:00.
    expect(await claim(new Date('2026-11-23T21:59:00Z'))).toEqual([]);
    expect(await claim(new Date('2026-11-23T22:00:01Z'))).toMatchObject([
      { gameId: late, action: 'send' },
    ]);
  });

  it('публікація не вийшла — гра, що чекала через межу, повертається в чергу', async () => {
    const gm = await userWithAge(30);
    const ids: number[] = [];
    for (let i = 0; i <= CHANNEL_DAILY_POSTS; i++) {
      ids.push(await createGame(gm.cookie, { showInChannel: true }, true));
    }
    const sent = (await claim()).map((i) => i.gameId);
    const late = ids.find((id) => !sent.includes(id))!;
    expect((await row(late))!.lastError).toBe(DAILY_LIMIT);
    await markChannelFailed(deps, sent[0]!, { action: 'send', retryable: false, error: 'e' });
    expect(await claim()).toMatchObject([{ gameId: late, action: 'send' }]);
  });

  it('публікація, що не вийшла, до межі не рахується; повторний показ тієї ж гри — рахується', async () => {
    const { gm, id } = await published();
    let now = new Date();
    for (let i = 1; i <= CHANNEL_DAILY_POSTS; i++) {
      const [item] = await claim(now);
      expect(item).toMatchObject({ action: 'send' });
      if (i === 1) {
        await markChannelFailed(
          deps,
          id,
          { action: 'send', retryable: true, rateLimited: true },
          now,
        );
        expect((await row(id))!.dayPosts).toBe(0);
        now = plus(2000, now);
        expect(await claim(now)).toHaveLength(1);
      }
      await markChannelSent(deps, id, { action: 'send', messageId: i }, now);
      await db.update(games).set({ showInChannel: false }).where(eq(games.id, id));
      await reconcileChannelPosts(deps, now);
      expect(await claim(now)).toMatchObject([{ action: 'delete' }]);
      await markChannelSent(deps, id, { action: 'delete', messageId: i }, now);
      await db.update(games).set({ showInChannel: true }).where(eq(games.id, id));
      now = plus(CHANNEL_REPOST_MS, now);
      await reconcileChannelPosts(deps, now);
    }
    expect((await row(id))!.dayPosts).toBe(CHANNEL_DAILY_POSTS);
    expect(await claim(now)).toEqual([]);
    expect((await call('get', `/api/games/${id}`, gm.cookie)).body.channelPost.reason).toBe(
      'limit',
    );
  });

  it('невідомий наслідок публікації — без повтору', async () => {
    const { id } = await published();
    await claim();
    await markChannelFailed(deps, id, { action: 'send', retryable: true, uncertain: true });
    expect(await row(id)).toMatchObject({ state: 'failed', lastError: OUTCOME_UNKNOWN });
  });

  it('запізнілі звіти не псують рядок', async () => {
    const { id, messageId } = await posted();
    const before = await row(id);
    await markChannelFailed(deps, id, { action: 'send', retryable: false });
    await markChannelSent(deps, id, { action: 'edit', messageId });
    await markChannelSent(deps, id, { action: 'delete', messageId: messageId + 1 });
    const after = await row(id);
    expect({ ...after, checkedAt: null, updatedAt: null }).toEqual({
      ...before,
      checkedAt: null,
      updatedAt: null,
    });
  });

  it('гру видалено фізично — рядок зникає', async () => {
    const { id } = await posted();
    await db.delete(games).where(eq(games.id, id));
    expect(await row(id)).toBeUndefined();
  });
});

it('задачу звірення зареєстровано', () => {
  resetRegistry();
  registerJobs();
  expect(getHandler(CHANNEL_RECONCILE_JOB)).toBeDefined();
  expect(getRecurring(CHANNEL_RECONCILE_JOB)).toEqual({ everyMs: CHANNEL_RECONCILE_EVERY_MS });
  resetRegistry();
});

describe('допис-картинка', () => {
  const pngSize = (b64: string) => {
    const png = Buffer.from(b64, 'base64');
    expect(png.subarray(1, 4).toString()).toBe('PNG');
    return [png.readUInt32BE(16), png.readUInt32BE(20)];
  };

  it('нова гра — картка 1200×630 з підписом; звіт «photo» запам’ятовується', async () => {
    const { id } = await published();
    const [item] = await claim();
    expect(item).toMatchObject({ gameId: id, action: 'send', kind: 'photo' });
    expect(pngSize(item!.image!)).toEqual([1200, 630]);
    await markChannelSent(deps, id, { action: 'send', messageId: 500, kind: 'photo' });
    expect(await row(id)).toMatchObject({ state: 'posted', kind: 'photo', messageId: 500 });
  });

  it('обкладинка — тло картки; правка обкладинки оновлює картинку допису', async () => {
    const asked: string[] = [];
    const coverDeps = {
      ...deps,
      coverLoader: async (url: string) => {
        asked.push(url);
        return null;
      },
    };
    const { id } = await published();
    await db.update(games).set({ coverUrl: 'https://img.example/a.png' }).where(eq(games.id, id));
    await reconcileChannelPosts(deps);
    const [item] = await claimChannelPosts(coverDeps, { limit: 10 });
    expect(item!.kind).toBe('photo');
    expect(asked).toEqual(['https://img.example/a.png']);
    await markChannelSent(deps, id, { action: 'send', messageId: 501, kind: 'photo' });
    await db.update(games).set({ coverUrl: 'https://img.example/b.png' }).where(eq(games.id, id));
    await reconcileChannelPosts(deps);
    const [edit] = await claimChannelPosts(coverDeps, { limit: 10 });
    expect(edit).toMatchObject({ action: 'edit', kind: 'photo', messageId: 501 });
    expect(edit!.image).toBeDefined();
    expect(asked.at(-1)).toBe('https://img.example/b.png');
  });

  it('набір закрито чи вік піднято — картинка допису стає нейтральним написом, а не старою карткою', async () => {
    const { gm, id } = await published();
    await claim();
    await markChannelSent(deps, id, { action: 'send', messageId: 502, kind: 'photo' });
    await call('patch', `/api/games/${id}`, gm.cookie, { ageRating: '18+' });
    await reconcileChannelPosts(deps);
    const [edit] = await claim();
    expect(edit).toMatchObject({ action: 'edit', kind: 'photo' });
    expect(edit!.text).toContain('Деталі — на сайті, після входу');
    expect(pngSize(edit!.image!)).toEqual([1200, 630]);
  });

  it('прибирання допису-картинки — з картинкою «Оголошення прибрано» на випадок, якщо видалити не вдасться', async () => {
    const { gm, id } = await published();
    await claim();
    await markChannelSent(deps, id, { action: 'send', messageId: 503, kind: 'photo' });
    await call('patch', `/api/games/${id}`, gm.cookie, { showInChannel: false });
    await reconcileChannelPosts(deps);
    const [del] = await claim();
    expect(del).toMatchObject({ action: 'delete', kind: 'photo', text: 'Оголошення прибрано' });
    expect(pngSize(del!.image!)).toEqual([1200, 630]);
  });

  it('вікова гра з самого початку — текстом, без картки', async () => {
    const { id } = await published({ ageRating: '18+', title: 'Прокляття Страда' });
    const [item] = await claim();
    expect(item).toMatchObject({ gameId: id, action: 'send', kind: 'text' });
    expect(item!.image).toBeUndefined();
  });

  it('без кешу картинок — картка без обкладинки, усе одно картинкою', async () => {
    const { id } = await published();
    const [item] = await claimChannelPosts({ db: deps.db, env: deps.env }, { limit: 10 });
    expect(item).toMatchObject({ gameId: id, kind: 'photo' });
    expect(pngSize(item!.image!)).toEqual([1200, 630]);
  });

  it('повільна обкладинка не затримує видачу: за 3 с — картка без неї', async () => {
    const { id } = await published();
    await db
      .update(games)
      .set({ coverUrl: 'https://img.example/slow.png' })
      .where(eq(games.id, id));
    await reconcileChannelPosts(deps);
    const slow = { ...deps, coverLoader: () => new Promise<null>(() => undefined) };
    const started = Date.now();
    const [item] = await claimChannelPosts(slow, { limit: 10 });
    expect(Date.now() - started).toBeLessThan(6_000);
    expect(item).toMatchObject({ gameId: id, kind: 'photo' });
  });
});
