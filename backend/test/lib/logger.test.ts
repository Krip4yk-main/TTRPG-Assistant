import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { DrizzleQueryError } from 'drizzle-orm';
import express from 'express';
import { loadEnv, logSecrets } from '../../src/config/env.js';
import { captureLogs, configureLogger, defaultLogLevel, logger } from '../../src/lib/logger.js';
import { errorHandler } from '../../src/http/errors.js';
import { closeDeps, createUser, resetDb, testDeps } from '../helpers.js';

// Синтетичний токен збирається під час виконання, щоб у коді не було рядка, схожого на
// справжній токен Telegram (secret scanning GitHub).
const FAKE_BOT_SECRET = 'X'.repeat(35);
const FAKE_BOT_TOKEN = ['123456789', FAKE_BOT_SECRET].join(':');

const INTERNAL_KEY = 'internal-key-SECRET-0123456789abcdefghij';
const DEV_CODE = 'devcode-Zq8xV3pL0aB7nM2kR5tY9wE1';

let cap: ReturnType<typeof captureLogs>;
beforeEach(() => {
  cap = captureLogs();
  configureLogger({ level: 'trace', nodeEnv: 'test', secrets: [INTERNAL_KEY, DEV_CODE] });
});
afterEach(() => cap.restore());

const out = () => cap.raw.join('');

describe('logger basics', () => {
  it('writes JSON with service, env, version, level label and message', () => {
    logger.info({ a: 1 }, 'hello');
    expect(cap.lines[0]).toMatchObject({
      service: 'backend',
      env: expect.any(String),
      version: expect.any(String),
      level: 'info',
      msg: 'hello',
      a: 1,
    });
  });

  it('defaults: silent in tests, info in production, debug locally', () => {
    expect(defaultLogLevel('test')).toBe('silent');
    expect(defaultLogLevel('production')).toBe('info');
    expect(defaultLogLevel('development')).toBe('debug');
    expect(defaultLogLevel(undefined)).toBe('debug');
  });

  it('LOG_LEVEL is validated by the env schema', () => {
    const base = {
      DATABASE_URL: 'mysql://x',
      REDIS_URL: 'redis://x',
      IDENTITY_PEPPER: 'p'.repeat(32),
      INTERNAL_API_KEY: INTERNAL_KEY,
    };
    expect(loadEnv({ ...base, LOG_LEVEL: 'warn' }).LOG_LEVEL).toBe('warn');
    expect(loadEnv(base).LOG_LEVEL).toBeUndefined();
    expect(() => loadEnv({ ...base, LOG_LEVEL: 'loud' })).toThrow(/LOG_LEVEL/);
  });

  it('respects the configured level', () => {
    configureLogger({ level: 'warn', nodeEnv: 'test', secrets: [] });
    logger.info('dropped');
    logger.warn('kept');
    expect(cap.lines.map((l) => l.msg)).toEqual(['kept']);
  });

  it('serializes errors with message and stack', () => {
    logger.error({ err: new Error('boom') }, 'failed');
    expect(cap.lines[0]!.err).toMatchObject({ type: 'Error', message: 'boom' });
  });
});

describe('redaction', () => {
  it('cookies (request and response headers, any key containing cookie)', () => {
    logger.info({
      req: { headers: { cookie: 'nri_sid=sid-value-1' } },
      res: { headers: { 'set-cookie': 'nri_sid=sid-value-2' } },
      cookies: { nri_sid: 'sid-value-3' },
    });
    expect(out()).not.toMatch(/sid-value/);
    expect(out()).toContain('[REDACTED]');
  });

  it('authorization header', () => {
    logger.info({ headers: { authorization: 'Bearer abc.def.ghi' } });
    logger.info({ deep: { nested: { Authorization: 'Basic dXNlcjpwYXNz' } } });
    expect(out()).not.toContain('abc.def.ghi');
    expect(out()).not.toContain('dXNlcjpwYXNz');
  });

  it('x-csrf-token header', () => {
    logger.info({ headers: { 'x-csrf-token': 'csrf-value-123' } });
    expect(out()).not.toContain('csrf-value-123');
  });

  it('passwords', () => {
    logger.info({ body: { password: 'hunter2-pw', newPassword: 'hunter3-pw' } });
    logger.info({ MYSQL_PASSWORD: 'hunter4-pw' });
    logger.info('connect mysql://nri:hunter5-pw@mysql:3306/nri');
    expect(out()).not.toMatch(/hunter\d-pw/);
  });

  it('tokens', () => {
    logger.info({ token: 'tok-1', sessionToken: 'tok-2', link: { linkToken: 'tok-3' } });
    logger.info(`bot https://api.telegram.org/bot${FAKE_BOT_TOKEN}/x`);
    expect(out()).not.toMatch(/tok-\d/);
    expect(out()).not.toContain(FAKE_BOT_SECRET);
  });

  it('dev-login codes (by key and by value anywhere)', () => {
    logger.info({ devLoginCode: 'other-code-value-0123456789' });
    logger.info({ DEV_LOGIN_CODES: `tester:${DEV_CODE}` });
    logger.info(`attempt with ${DEV_CODE}`);
    logger.info({ note: { text: `x ${DEV_CODE} y` } });
    expect(out()).not.toContain(DEV_CODE);
    expect(out()).not.toContain('other-code-value');
  });

  it('INTERNAL_API_KEY (header, env-style key, raw value in text and errors)', () => {
    logger.info({ headers: { 'x-internal-key': 'hdr-key-value-0123' } });
    logger.info({ INTERNAL_API_KEY: INTERNAL_KEY });
    logger.warn(`calling bot with ${INTERNAL_KEY}`);
    logger.error({ err: new Error(`bad key ${INTERNAL_KEY}`) }, 'failed');
    expect(out()).not.toContain(INTERNAL_KEY);
    expect(out()).not.toContain('hdr-key-value');
  });

  it('ICS secret token in /api/cal/… paths', () => {
    logger.info({ url: '/api/cal/Sx7_kQ-secretfeed123.ics?x=1' });
    logger.info('fetched https://nri.example/api/cal/Sx7_kQ-secretfeed123.ics');
    logger.error({ err: new Error('GET /api/cal/Sx7_kQ-secretfeed123.ics failed') });
    expect(out()).not.toContain('secretfeed123');
    expect(out()).toContain('/api/cal/[REDACTED]');
  });

  it('e-mail addresses (by key and by value)', () => {
    logger.info({ email: 'jane@example.com' });
    logger.info({ to: 'john.doe+tag@mail.example.org' });
    logger.info('send to someone@example.net failed');
    logger.error({ err: new Error('rejected: ann@example.io') });
    expect(out()).not.toMatch(/@example\.|@mail\.example/);
  });

  it('every line stays valid JSON after scrubbing', () => {
    logger.info({ m: `quote " and ${INTERNAL_KEY} and a@b.cc` });
    expect(cap.lines).toHaveLength(1);
  });
});

describe('logSecrets', () => {
  it('collects secret env values, including dev-login codes', () => {
    const env = loadEnv({
      DATABASE_URL: 'mysql://x',
      REDIS_URL: 'redis://x',
      IDENTITY_PEPPER: 'p'.repeat(32),
      INTERNAL_API_KEY: INTERNAL_KEY,
      NODE_ENV: 'production',
      DEPLOY_ENV: 'dev',
      PUBLIC_BASE_URL: 'https://beta.example',
      DEV_LOGIN_ENABLED: 'true',
      DEV_LOGIN_CODES: `tester:${DEV_CODE}`,
      TELEGRAM_CLIENT_ID: '1',
      TELEGRAM_CLIENT_SECRET: 's'.repeat(40),
    });
    const secrets = logSecrets(env);
    expect(secrets).toContain(INTERNAL_KEY);
    expect(secrets).toContain(DEV_CODE);
    expect(secrets).toContain('p'.repeat(32));
    expect(secrets).toContain('s'.repeat(40));
  });
});

describe('database errors never leak bound values', () => {
  const NICK = 'LeakyNick01';
  const MAIL = 'leaky.person@example.com';
  const TOKEN = 'tok-LEAK-0123456789';

  it('DrizzleQueryError: params, the params part of the message and the cause text are dropped', () => {
    const cause = Object.assign(new Error(`Duplicate entry '${NICK}' for key 'users.nickname'`), {
      code: 'ER_DUP_ENTRY',
      errno: 1062,
      sqlState: '23000',
      sqlMessage: `Duplicate entry '${NICK}' for key 'users.nickname'`,
    });
    const err = new DrizzleQueryError(
      'insert into `users` (`nickname`, `email`, `token`) values (?, ?, ?)',
      [NICK, MAIL, TOKEN],
      cause,
    );
    logger.error({ err }, 'failed');
    for (const s of [NICK, 'leaky.person', TOKEN]) expect(out()).not.toContain(s);
    expect(cap.lines[0]!.err).toMatchObject({
      type: 'DrizzleQueryError',
      message: expect.stringContaining('Failed query: insert into `users`'),
      cause: { code: 'ER_DUP_ENTRY', errno: 1062, sqlState: '23000' },
    });
  });

  describe('real MySQL error through errorHandler', () => {
    const depsP = testDeps();
    afterAll(async () => closeDeps(await depsP));

    it('a duplicate-key failure is logged with codes only', async () => {
      const deps = await depsP;
      await resetDb(deps.db);
      await createUser(deps.db, { nickname: NICK });
      const app = express();
      app.get('/boom', async () => {
        await createUser(deps.db, { nickname: NICK });
      });
      app.use(errorHandler);
      const res = await request(app).get('/boom');
      expect(res.status).toBe(500);
      const line = cap.lines.find((l) => l.msg === 'unhandled error');
      expect(line).toBeDefined();
      expect(out()).not.toContain(NICK);
      expect(JSON.stringify(line)).toContain('ER_DUP_ENTRY');
    });
  });
});
