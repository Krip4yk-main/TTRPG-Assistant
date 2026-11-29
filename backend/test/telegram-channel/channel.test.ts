import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { eq } from 'drizzle-orm';
import type { ChannelPostItem } from '@nri/shared';
import { createApp } from '../../src/app.js';
import {
  channelPosts,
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
  CHANNEL_REPOST_MS,
  CHANNEL_REVIVE_MS,
  CHANNEL_SEATS_EVERY_MS,
  CHANNEL_UNREACHABLE_MS,
  claimChannelPosts,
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
    expect(item!.text.endsWith(`${deps.env.PUBLIC_BASE_URL}/games/${id}`)).toBe(true);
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

  it.each(['16+', '18+', '21+'])('%s — ні', async (ageRating) => {
    const { id } = await published({ ageRating });
    await reconcileChannelPosts(deps);
    expect(await claim()).toEqual([]);
    expect((await row(id))?.state ?? 'removed').toBe('removed');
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

  it('вік піднято, поки рядок чекав і звірення не було, — видача не публікує', async () => {
    const { id } = await published();
    await db.update(games).set({ ageRating: '18+' }).where(eq(games.id, id));
    expect(await claim()).toEqual([]);
    expect(await row(id)).toMatchObject({ state: 'removed', dirty: false, lockedUntil: null });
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

  it('вік піднято через PATCH', async () => {
    const { gm, id } = await posted();
    await call('patch', `/api/games/${id}`, gm.cookie, { ageRating: '18+' });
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
    expect(own.body.channelPost).toEqual({ state: 'failed', url: null });
    await call('patch', `/api/games/${id}`, gm.cookie, { showInChannel: false });
    expect((await row(id))!.state).toBe('removed');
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
    const later = plus(CHANNEL_REVIVE_MS + 1000);
    await reconcileChannelPosts(deps, later);
    expect(await claim(later)).toMatchObject([{ action: 'delete' }]);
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
