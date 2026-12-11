import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/app.js';
import { authIdentities } from '../../src/db/schema/index.js';
import { closeDeps, createUser, resetDb, testDeps } from '../helpers.js';

const deps = await testDeps();
const { db } = deps;
const app = createApp(deps);
const INTERNAL_KEY = deps.env.INTERNAL_API_KEY;

afterAll(() => closeDeps(deps));
beforeEach(() => resetDb(db));

const whois = (telegramId: unknown, key: string | null = INTERNAL_KEY) => {
  const r = request(app).post('/api/internal/telegram/whois');
  return (key === null ? r : r.set('X-Internal-Key', key)).send({ telegramId });
};

async function linked(subject: string, overrides: Parameters<typeof createUser>[1] = {}) {
  const u = await createUser(db, { nickname: 'Мандрівниця', ...overrides });
  await db
    .insert(authIdentities)
    .values({ userId: u.id, provider: 'telegram', subject, displayName: 'x' });
  return u;
}

describe('POST /api/internal/telegram/whois', () => {
  it('лише з внутрішнім ключем', async () => {
    expect((await whois(501, null)).status).toBe(401);
    expect((await whois(501, 'wrong-key-0123456789abcdefghijklmnop')).status).toBe(401);
  });

  it('прив’язаний Telegram — нікнейм і дизайн; число й рядок однаково', async () => {
    await linked('501', { uiTheme: 'dungeon' });
    for (const id of [501, '501']) {
      const res = await whois(id);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ linked: true, nickname: 'Мандрівниця', theme: 'dungeon' });
    }
  });

  it('невідомий Telegram чи інший провайдер з тим самим id — не прив’язаний', async () => {
    const u = await createUser(db);
    await db
      .insert(authIdentities)
      .values({ userId: u.id, provider: 'google', subject: '502', displayName: 'x' });
    expect((await whois(502)).body).toEqual({ linked: false });
    expect((await whois(999)).body).toEqual({ linked: false });
  });

  it('видалений акаунт — не прив’язаний; без нікнейма — прив’язаний без імені', async () => {
    await linked('503', { status: 'deleted' });
    expect((await whois(503)).body).toEqual({ linked: false });
    await linked('504', { nickname: null });
    expect((await whois(504)).body).toMatchObject({ linked: true, nickname: null });
  });

  it('некоректний id — 400', async () => {
    expect((await whois('')).status).toBe(400);
    expect((await whois({ a: 1 })).status).toBe(400);
  });
});
