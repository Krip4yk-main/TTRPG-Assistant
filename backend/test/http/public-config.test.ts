import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { publicConfigSchema } from '@nri/shared';
import { createApp } from '../../src/app.js';
import { closeDeps, resetDb, testDeps } from '../helpers.js';

const base = await testDeps();

async function appWith(extra: Record<string, string>) {
  const d = await testDeps(extra);
  d.redis.disconnect();
  return createApp({ ...d, db: base.db, redis: base.redis });
}

beforeEach(async () => {
  await base.redis.flushdb();
  // Партнери з інших тестів у тій самій БД увімкнули б `partners`/`shopKit`.
  await resetDb(base.db);
});
afterAll(async () => {
  await base.redis.flushdb();
  await closeDeps(base);
});

describe('GET /api/public-config', () => {
  it('is all off with an empty .env', async () => {
    const res = await request(await appWith({})).get('/api/public-config');
    expect(res.status).toBe(200);
    expect(publicConfigSchema.parse(res.body)).toEqual({
      telegramBotUsername: null,
      providers: { telegram: false, google: false, discord: false },
      telegramOidc: false,
      gamesChannelEnabled: false,
      unlistedGames: true,
      gamesChannelUrl: null,
      contactEmail: null,
      owner: { name: null, address: null, phone: null },
      partners: false,
      shopKit: false,
      clubs: false,
      events: false,
      venues: false,
      poster: false,
      widgets: false,
      sponsorBlock: false,
      conventions: false,
      gameExchange: false,
    });
  });

  it('turns providers on from the backend env', async () => {
    const app = await appWith({
      TELEGRAM_BOT_TOKEN: '123:abc',
      TELEGRAM_BOT_USERNAME: '@nri_test_bot',
      GOOGLE_CLIENT_ID: 'g-id',
      GOOGLE_CLIENT_SECRET: 'g-secret',
      DISCORD_CLIENT_ID: 'd-id',
      DISCORD_CLIENT_SECRET: 'd-secret',
    });
    const res = await request(app).get('/api/public-config');
    expect(res.body).toEqual({
      telegramBotUsername: 'nri_test_bot',
      providers: { telegram: true, google: true, discord: true },
      telegramOidc: false,
      gamesChannelEnabled: false,
      unlistedGames: true,
      gamesChannelUrl: null,
      contactEmail: null,
      owner: { name: null, address: null, phone: null },
      partners: false,
      shopKit: false,
      clubs: false,
      events: false,
      venues: false,
      poster: false,
      widgets: false,
      sponsorBlock: false,
      conventions: false,
      gameExchange: false,
    });
  });

  it('telegramOidc: both OpenID keys; nothing of them is shown', async () => {
    const secret = ['oidc', 'secret'].join('-');
    const res = await request(
      await appWith({ TELEGRAM_CLIENT_ID: '123456', TELEGRAM_CLIENT_SECRET: secret }),
    ).get('/api/public-config');
    expect(publicConfigSchema.parse(res.body).telegramOidc).toBe(true);
    expect(res.text).not.toContain(secret);
    expect(res.text).not.toContain('123456');
  });

  it('shows the contact email from .env; a malformed one stops the start', async () => {
    const email = ['legal', 'example.com'].join('@');
    const res = await request(await appWith({ PUBLIC_CONTACT_EMAIL: email })).get(
      '/api/public-config',
    );
    expect(publicConfigSchema.parse(res.body).contactEmail).toBe(email);
    await expect(appWith({ PUBLIC_CONTACT_EMAIL: 'not an email' })).rejects.toThrow(
      'PUBLIC_CONTACT_EMAIL',
    );
  });

  it('shows the owner details from .env; a malformed phone stops the start', async () => {
    const res = await request(
      await appWith({
        LEGAL_OWNER_NAME: 'Test Owner',
        LEGAL_OWNER_ADDRESS: 'Test street, 1',
        LEGAL_OWNER_PHONE: '+380 00 000 00 00',
      }),
    ).get('/api/public-config');
    expect(publicConfigSchema.parse(res.body).owner).toEqual({
      name: 'Test Owner',
      address: 'Test street, 1',
      phone: '+380 00 000 00 00',
    });
    await expect(appWith({ LEGAL_OWNER_PHONE: 'call me' })).rejects.toThrow('LEGAL_OWNER_PHONE');
  });

  it('needs both parts of a provider (id+secret, username+token)', async () => {
    const app = await appWith({
      TELEGRAM_BOT_USERNAME: 'nri_test_bot',
      GOOGLE_CLIENT_ID: 'g-id',
      DISCORD_CLIENT_SECRET: 'd-secret',
    });
    const res = await request(app).get('/api/public-config');
    expect(res.body).toEqual({
      telegramBotUsername: null,
      providers: { telegram: false, google: false, discord: false },
      telegramOidc: false,
      gamesChannelEnabled: false,
      unlistedGames: true,
      gamesChannelUrl: null,
      contactEmail: null,
      owner: { name: null, address: null, phone: null },
      partners: false,
      shopKit: false,
      clubs: false,
      events: false,
      venues: false,
      poster: false,
      widgets: false,
      sponsorBlock: false,
      conventions: false,
      gameExchange: false,
    });
  });

  it('is cacheable for a minute, needs no session and sets no cookies', async () => {
    const res = await request(await appWith({})).get('/api/public-config');
    expect(res.headers['cache-control']).toBe('public, max-age=60');
    expect(res.headers['set-cookie']).toBeUndefined();
  });

  it('exposes nothing but the documented keys, even on a beta server with dev login', async () => {
    const app = await appWith({
      DEPLOY_ENV: 'dev',
      NODE_ENV: 'production',
      PUBLIC_BASE_URL: 'https://dev.nri.example.com',
      TRUST_PROXY: '1',
      DEV_LOGIN_ENABLED: 'true',
      DEV_LOGIN_CODES: 'alice:beta-test-code-alice-0123456789',
      TELEGRAM_BOT_TOKEN: '123:abc',
      TELEGRAM_BOT_USERNAME: 'nri_test_bot',
      TELEGRAM_GAMES_CHANNEL_ID: '-1001234567890',
    });
    const res = await request(app).get('/api/public-config');
    expect(Object.keys(res.body as object).sort()).toEqual([
      'clubs',
      'contactEmail',
      'conventions',
      'events',
      'gameExchange',
      'gamesChannelEnabled',
      'gamesChannelUrl',
      'owner',
      'partners',
      'poster',
      'providers',
      'shopKit',
      'sponsorBlock',
      'telegramBotUsername',
      'telegramOidc',
      'unlistedGames',
      'venues',
      'widgets',
    ]);
    expect(Object.keys((res.body as { providers: object }).providers).sort()).toEqual([
      'discord',
      'google',
      'telegram',
    ]);
    const text = JSON.stringify(res.body);
    expect(text).not.toContain('alice');
    expect(text).not.toContain('123:abc');
    expect(text).not.toContain('1234567890');
  });
});
