import {
  createHash,
  createHmac,
  generateKeyPairSync,
  sign as signRaw,
  type KeyObject,
} from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { eq } from 'drizzle-orm';
import { createApp } from '../../src/app.js';
import { resetOwnerBootstrapWarning } from '../../src/auth/owner-bootstrap.js';
import { defaultOAuthProviders } from '../../src/auth/providers/index.js';
import { createTelegramProvider } from '../../src/auth/providers/telegram-oidc.js';
import { authIdentities, moderationLog, sessions, users } from '../../src/db/schema/index.js';
import { logger } from '../../src/lib/logger.js';
import { deleteAccount, banUser } from '../../src/users/users.service.js';
import { closeDeps, createUser, resetDb, testDeps } from '../helpers.js';
import { sign, TEST_BOT_TOKEN } from './telegram-sign.js';

/*
 * Справжній `openid-client` проти фальшивого Telegram: мережу підмінено, тож підпис ID Token, iss,
 * aud, exp, state і PKCE перевіряє сама бібліотека. Інший URL кидає помилку.
 */
const ISSUER = 'https://oauth.telegram.org';
const CLIENT_ID = '123456789';
/** З «-» і «_»: відсоткового кодування в Basic Telegram не розуміє. */
const CLIENT_SECRET = ['telegram', 'client_secret', 'x~y'].join('-');
const BASE = 'https://nri.example';
const REDIRECT = `${BASE}/api/auth/telegram/callback`;
/** Telegram id людини; `sub` у токені — навмисно інше число. */
const TG_ID = 987654321;
const SUB = '1234123412341234123';
const OWNER_TG = '5550001';

const key = generateKeyPairSync('rsa', { modulusLength: 2048 });
const otherKey = generateKeyPairSync('rsa', { modulusLength: 2048 });
const b64u = (b: Buffer | string) => Buffer.from(b).toString('base64url');
function jwt(claims: Record<string, unknown>, privateKey: KeyObject = key.privateKey): string {
  const head = b64u(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: 'k1' }));
  const body = b64u(JSON.stringify(claims));
  return `${head}.${body}.${b64u(signRaw('sha256', Buffer.from(`${head}.${body}`), privateKey))}`;
}
function hsJwt(claims: Record<string, unknown>): string {
  const head = b64u(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = b64u(JSON.stringify(claims));
  return `${head}.${body}.${createHmac('sha256', CLIENT_SECRET).update(`${head}.${body}`).digest('base64url')}`;
}
const json = (x: unknown, status = 200) =>
  new Response(JSON.stringify(x), { status, headers: { 'content-type': 'application/json' } });

let idToken = '';
/** Telegram віддає помилки обміну з кодом 200. */
let tokenError = '';
let tokenCalls: { body: URLSearchParams; auth: string | null }[] = [];
const fakeFetch = async (url: string, init?: RequestInit): Promise<Response> => {
  if (url === `${ISSUER}/.well-known/openid-configuration`) {
    return json({
      issuer: ISSUER,
      authorization_endpoint: `${ISSUER}/auth`,
      token_endpoint: `${ISSUER}/token`,
      jwks_uri: `${ISSUER}/.well-known/jwks.json`,
      response_types_supported: ['code'],
      id_token_signing_alg_values_supported: ['RS256', 'ES256', 'EdDSA', 'ES256K'],
      token_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post'],
      code_challenge_methods_supported: ['plain', 'S256'],
    });
  }
  if (url === `${ISSUER}/.well-known/jwks.json`) {
    const jwk = key.publicKey.export({ format: 'jwk' });
    return json({ keys: [{ ...jwk, kid: 'k1', alg: 'RS256', use: 'sig' }] });
  }
  if (url === `${ISSUER}/token`) {
    tokenCalls.push({
      body: new URLSearchParams(String(init?.body)),
      auth: new Headers(init?.headers).get('authorization'),
    });
    if (tokenError) return json({ error: tokenError });
    return json({ access_token: 'at', token_type: 'Bearer', expires_in: 3600, id_token: idToken });
  }
  throw new Error(`unexpected network call in test: ${url}`);
};

const now = () => Math.floor(Date.now() / 1000);
const claims = (over: Record<string, unknown> = {}) => ({
  iss: ISSUER,
  aud: CLIENT_ID,
  sub: SUB,
  id: TG_ID,
  name: 'Ada L',
  preferred_username: 'ada',
  picture: 'https://cdn.example/a.jpg',
  iat: now(),
  exp: now() + 3600,
  ...over,
});
const telegram = createTelegramProvider({
  clientId: CLIENT_ID,
  clientSecret: CLIENT_SECRET,
  publicBaseUrl: `${BASE}/`,
  customFetch: fakeFetch,
});
const flow = { codeVerifier: 'v'.repeat(43), state: 's-1', nonce: 'n-1' };
const exchange = () =>
  telegram.exchange({ ...flow, callbackParams: new URLSearchParams({ code: 'c', state: 's-1' }) });

const base = await testDeps({ TELEGRAM_BOT_TOKEN: TEST_BOT_TOKEN, OWNER_TELEGRAM_ID: OWNER_TG });
const deps = { ...base, oauthProviders: { telegram } };
const { db, redis } = deps;
const app = createApp(deps);

beforeEach(async () => {
  idToken = jwt(claims());
  tokenError = '';
  tokenCalls = [];
  resetOwnerBootstrapWarning();
  await resetDb(db);
  await redis.flushdb();
});
afterAll(async () => {
  await redis.flushdb();
  await closeDeps(base);
});

const cookies = (res: request.Response) =>
  ((res.headers['set-cookie'] ?? []) as unknown as string[]).join(';');
async function oidcLogin(agent = request.agent(app), qs = '') {
  const started = await agent.get(`/api/auth/telegram/start${qs}`);
  const state = new URL(started.headers.location as string).searchParams.get('state')!;
  const res = await agent.get(`/api/auth/telegram/callback?code=c&state=${state}`);
  return { agent, state, res };
}
async function widgetLogin(id: string) {
  const agent = request.agent(app);
  const csrf = /nri_csrf=([^;]+)/.exec(cookies(await agent.get('/api/auth/ping')))![1]!;
  const body = sign({ id, first_name: 'Ada', auth_date: String(now()) }, TEST_BOT_TOKEN);
  const res = await agent.post('/api/auth/telegram').set('x-csrf-token', csrf).send(body);
  expect(res.status).toBe(200);
  return { agent, userId: res.body.user.id as number };
}

describe('telegram provider (openid-client)', () => {
  it('адреса входу: scope, PKCE, наш redirect, без nonce', async () => {
    const url = await telegram.createAuthorizationUrl(flow);
    expect(url.origin + url.pathname).toBe(`${ISSUER}/auth`);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      response_type: 'code',
      client_id: CLIENT_ID,
      redirect_uri: REDIRECT,
      scope: 'openid profile telegram:bot_access',
      state: 's-1',
      code_challenge: createHash('sha256').update(flow.codeVerifier).digest('base64url'),
      code_challenge_method: 'S256',
    });
  });

  it('ідентичність — за claim id, не sub; обмін — Basic і verifier', async () => {
    expect(await exchange()).toEqual({
      provider: 'telegram',
      subject: String(TG_ID),
      displayName: 'Ada L',
      avatarUrl: 'https://cdn.example/a.jpg',
    });
    const [call] = tokenCalls;
    expect(call!.body.get('code_verifier')).toBe(flow.codeVerifier);
    expect(call!.body.get('redirect_uri')).toBe(REDIRECT);
    const credentials = Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString('base64');
    expect(call!.auth).toBe(`Basic ${credentials}`);
    expect(call!.body.get('client_id')).toBe(CLIENT_ID);
    expect(call!.body.has('client_secret')).toBe(false);
  });

  it('id рядком; без імені — username; без фото — null', async () => {
    idToken = jwt(claims({ id: '42', name: undefined, picture: undefined }));
    expect(await exchange()).toMatchObject({ subject: '42', displayName: 'ada', avatarUrl: null });
  });

  it.each([
    ['немає id', { id: undefined }],
    ['id не число', { id: 'abc' }],
    ['id з провідним нулем', { id: '042' }],
    ['id неточний', { id: 2 ** 60 }],
    ['id відʼємний', { id: -5 }],
    ['id обʼєкт', { id: { a: 1 } }],
    ['чужий aud', { aud: '999' }],
    ['чужий iss', { iss: 'https://evil.example' }],
    ['прострочений', { iat: now() - 7200, exp: now() - 3600 }],
    ['немає sub', { sub: undefined }],
  ])('відхиляє: %s', async (_name, over) => {
    idToken = jwt(claims(over));
    await expect(exchange()).rejects.toThrow();
  });

  it('відхиляє чужий підпис, HS256 секретом клієнта й відповідь без токена', async () => {
    for (const t of [jwt(claims(), otherKey.privateKey), hsJwt(claims()), '']) {
      idToken = t;
      await expect(exchange(), t.slice(0, 20)).rejects.toThrow();
    }
  });

  it('увімкнено лише з обома ключами; один — бекенд не стартує', async () => {
    expect(defaultOAuthProviders(base.env).telegram).toBeUndefined();
    const on = { ...base.env, TELEGRAM_CLIENT_ID: '1', TELEGRAM_CLIENT_SECRET: 'x' };
    expect(defaultOAuthProviders(on).telegram?.id).toBe('telegram');
    await expect(testDeps({ TELEGRAM_CLIENT_ID: '1' })).rejects.toThrow('TELEGRAM_CLIENT_SECRET');
    await expect(testDeps({ TELEGRAM_CLIENT_SECRET: 'x' })).rejects.toThrow(
      'TELEGRAM_CLIENT_SECRET',
    );
    await expect(
      testDeps({ TELEGRAM_CLIENT_ID: 'abc', TELEGRAM_CLIENT_SECRET: 'x' }),
    ).rejects.toThrow('TELEGRAM_CLIENT_ID');
  });
});

describe('маршрути', () => {
  it('без ключів — не знайдено; віджет працює', async () => {
    const off = createApp({ ...base, oauthProviders: {} });
    const res = await request(off).get('/api/auth/telegram/start');
    expect(res.headers.location).toBe('/login?error=NOT_FOUND');
    await widgetLogin('1');
  });

  it('новий користувач: профіль, returnTo; повторний вхід — той самий', async () => {
    const first = await oidcLogin(undefined, '?returnTo=/games');
    expect(first.res.headers.location).toBe('/complete-profile?returnTo=%2Fgames');
    expect(cookies(first.res)).toMatch(/nri_sid=/);
    await db.update(users).set({ status: 'active' });
    const again = await oidcLogin(undefined, '?returnTo=/games');
    expect(again.res.headers.location).toBe('/games');
    expect(await db.select().from(users)).toHaveLength(1);
    expect(await db.select().from(authIdentities)).toEqual([
      expect.objectContaining({ provider: 'telegram', subject: String(TG_ID) }),
    ]);
  });

  it('акаунт, створений віджетом, — той самий і через OpenID, і навпаки', async () => {
    const w = await widgetLogin(String(TG_ID));
    await db.update(users).set({ status: 'active' });
    const { res } = await oidcLogin();
    expect(res.headers.location).toBe('/');
    expect(await db.select().from(users)).toHaveLength(1);
    expect((await widgetLogin(String(TG_ID))).userId).toBe(w.userId);
  });

  it('скасування, чужий браузер, повтор коду, відмова обміну — без сесії', async () => {
    const log = vi.spyOn(logger, 'error').mockImplementation(() => {});
    try {
      const agent = request.agent(app);
      const s1 = new URL(
        (await agent.get('/api/auth/telegram/start')).headers.location as string,
      ).searchParams.get('state');
      const cancelled = await agent.get(
        `/api/auth/telegram/callback?error=access_denied&state=${s1}`,
      );
      expect(cancelled.headers.location).toBe('/login?error=OAUTH_CANCELLED');
      const s2 = new URL(
        (await agent.get('/api/auth/telegram/start')).headers.location as string,
      ).searchParams.get('state');
      const foreign = await request(app).get(`/api/auth/telegram/callback?code=c&state=${s2}`);
      expect(foreign.headers.location).toBe('/login?error=OAUTH_STATE_INVALID');
      idToken = jwt(claims({ id: undefined }));
      const bad = await agent.get(`/api/auth/telegram/callback?code=c&state=${s2}`);
      expect(bad.headers.location).toBe('/login?error=OAUTH_STATE_INVALID');
      const replay = await agent.get(`/api/auth/telegram/callback?code=c&state=${s2}`);
      expect(replay.headers.location).toBe('/login?error=OAUTH_STATE_INVALID');
      expect(await db.select().from(sessions)).toEqual([]);
      expect(await db.select().from(users)).toEqual([]);
      expect(JSON.stringify(log.mock.calls)).not.toContain(CLIENT_SECRET);
    } finally {
      log.mockRestore();
    }
  });

  it('відмова обміну: у журналі код причини без значень', async () => {
    const log = vi.spyOn(logger, 'error').mockImplementation(() => {});
    try {
      tokenError = 'invalid_grant';
      const { res } = await oidcLogin();
      expect(res.headers.location).toBe('/login?error=OAUTH_STATE_INVALID');
      expect(log.mock.calls[0]![0]).toMatchObject({ error: { reason: 'invalid_grant' } });
      tokenError = 'довгий текст з <даними>';
      await oidcLogin();
      expect(log.mock.calls[1]![0]).toMatchObject({ error: { reason: undefined } });
    } finally {
      log.mockRestore();
    }
  });

  it('забанений — екран бану; видалений — відновлення, без сесії', async () => {
    await oidcLogin();
    const [u] = await db.select().from(users);
    await db.update(users).set({ status: 'active', nickname: 'Ada', birthDate: '1990-05-05' });
    await deleteAccount(deps, u!.id);
    const gone = await oidcLogin();
    expect(gone.res.headers.location).toBe('/account/restore');
    expect(cookies(gone.res)).toMatch(/nri_restore=/);
    expect(cookies(gone.res)).not.toMatch(/nri_sid=[^;]/);
    await db.update(users).set({ status: 'active', nickname: 'Ada', deletedNickname: null });
    await banUser(deps, u!.id);
    const banned = await oidcLogin();
    expect(banned.res.headers.location).toMatch(/^\/login\?error=ACCOUNT_BANNED&appeal=/);
    expect(cookies(banned.res)).not.toMatch(/nri_sid=[^;]/);
  });
});

describe('власник', () => {
  const role = async () => (await db.select().from(users)).map((u) => u.role);

  it('перший вхід з OWNER_TELEGRAM_ID призначає власника; збіг лише sub — ні', async () => {
    idToken = jwt(claims({ sub: OWNER_TG }));
    await oidcLogin();
    expect(await role()).toEqual(['user']);
    await resetDb(db);
    idToken = jwt(claims({ id: Number(OWNER_TG) }));
    await oidcLogin();
    expect(await role()).toEqual(['owner']);
    expect(await db.select().from(moderationLog)).toEqual([
      expect.objectContaining({ action: 'owner.bootstrap', meta: { from: 'user', via: 'login' } }),
    ]);
  });

  it('власник уже є — без змін', async () => {
    await createUser(db, { role: 'owner', nickname: 'Boss' });
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    idToken = jwt(claims({ id: Number(OWNER_TG) }));
    await oidcLogin();
    warn.mockRestore();
    expect((await role()).filter((r) => r === 'owner')).toHaveLength(1);
  });

  it('через відновлення видаленого — теж', async () => {
    idToken = jwt(claims({ id: Number(OWNER_TG) }));
    await oidcLogin();
    const [u] = await db.select().from(users);
    await db
      .update(users)
      .set({ status: 'active', role: 'user', nickname: 'Ada', birthDate: '1990-05-05' });
    await deleteAccount(deps, u!.id);
    const agent = request.agent(app);
    const csrf = /nri_csrf=([^;]+)/.exec(cookies(await agent.get('/api/auth/ping')))![1]!;
    await oidcLogin(agent);
    const res = await agent.post('/api/auth/restore').set('x-csrf-token', csrf);
    expect(res.status).toBe(200);
    expect(await role()).toEqual(['owner']);
  });
});

describe('прив’язка (mode=link)', () => {
  it('додає Telegram до акаунта; зайнятий іншим — відмова; без сесії — вхід', async () => {
    const other = await widgetLogin('777');
    const linked = await oidcLogin(other.agent, '?mode=link&returnTo=/account');
    // В акаунта вже є інший Telegram.
    expect(linked.res.headers.location).toMatch(/^\/account\?error=/);
    await db.delete(authIdentities).where(eq(authIdentities.userId, other.userId));
    const ok = await oidcLogin(other.agent, '?mode=link&returnTo=/account');
    expect(ok.res.headers.location).toBe('/account');
    const second = await widgetLogin('778');
    await db.delete(authIdentities).where(eq(authIdentities.userId, second.userId));
    const taken = await oidcLogin(second.agent, '?mode=link&returnTo=/account');
    expect(taken.res.headers.location).toMatch(/^\/account\?error=/);
    const anon = await request(app).get('/api/auth/telegram/start?mode=link');
    expect(anon.headers.location).toBe('/login?error=UNAUTHENTICATED');
  });
});
