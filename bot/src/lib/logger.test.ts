import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadEnv } from '../config/env.js';
import { captureLogs, configureLogger, defaultLogLevel, logger } from './logger.js';

// Синтетичний токен збирається під час виконання (secret scanning GitHub).
const BOT_SECRET = 'X'.repeat(35);
const BOT_TOKEN = ['123456789', BOT_SECRET].join(':');
const INTERNAL_KEY = 'bot-internal-key-SECRET-0123456789abcd';

let cap: ReturnType<typeof captureLogs>;
beforeEach(() => {
  cap = captureLogs();
  configureLogger({ level: 'trace', nodeEnv: 'test', secrets: [BOT_TOKEN, INTERNAL_KEY] });
});
afterEach(() => cap.restore());
const out = () => cap.raw.join('');

describe('bot logger', () => {
  it('writes JSON with service bot, env and version', () => {
    logger.info('started');
    expect(cap.lines[0]).toMatchObject({
      service: 'bot',
      env: expect.any(String),
      version: expect.any(String),
      level: 'info',
      msg: 'started',
    });
  });

  it('defaults: silent in tests, info in production, debug locally', () => {
    expect(defaultLogLevel('test')).toBe('silent');
    expect(defaultLogLevel('production')).toBe('info');
    expect(defaultLogLevel('development')).toBe('debug');
  });

  it('masks the Telegram bot token (in URLs and as a value)', () => {
    logger.error(`request https://api.telegram.org/bot${BOT_TOKEN}/sendMessage failed`);
    logger.error({ err: new Error(`401 for ${BOT_TOKEN}`) });
    logger.info({ TELEGRAM_BOT_TOKEN: BOT_TOKEN });
    expect(out()).not.toContain(BOT_SECRET);
  });

  it('masks INTERNAL_API_KEY (header, key and raw value)', () => {
    logger.info({ headers: { 'x-internal-key': INTERNAL_KEY } });
    logger.warn(`backend rejected ${INTERNAL_KEY}`);
    expect(out()).not.toContain(INTERNAL_KEY);
  });

  it('masks authorization, cookies, passwords, tokens, link tokens and e-mail', () => {
    logger.info({
      headers: { authorization: 'Bearer auth-1', cookie: 'sid=cookie-2' },
      password: 'pw-3',
      linkToken: 'link-4',
      email: 'jane@example.com',
    });
    logger.info('notify john@example.org and /api/cal/feedtoken-5.ics');
    for (const s of ['auth-1', 'cookie-2', 'pw-3', 'link-4', 'jane@', 'john@', 'feedtoken-5']) {
      expect(out()).not.toContain(s);
    }
  });
});

describe('bot logger errors', () => {
  it('drops query params and cause messages from serialized errors', () => {
    const err = Object.assign(new Error('Failed query: select ?\nparams: SecretNick'), {
      params: ['SecretNick'],
      cause: new Error("Duplicate entry 'SecretNick'"),
    });
    logger.error({ err }, 'failed');
    expect(out()).not.toContain('SecretNick');
    expect(cap.lines[0]!.err).toMatchObject({ message: 'Failed query: select ?' });
  });
});

describe('bot env: LOG_LEVEL and DEPLOY_ENV', () => {
  const base = {
    TELEGRAM_BOT_TOKEN: '123:abc',
    BACKEND_INTERNAL_URL: 'http://backend:3000',
    INTERNAL_API_KEY: 'k'.repeat(32),
  };
  it('validates LOG_LEVEL and defaults DEPLOY_ENV to local', () => {
    expect(loadEnv({ ...base, LOG_LEVEL: 'warn' }).LOG_LEVEL).toBe('warn');
    expect(loadEnv(base).LOG_LEVEL).toBeUndefined();
    expect(loadEnv(base).DEPLOY_ENV).toBe('local');
    expect(() => loadEnv({ ...base, LOG_LEVEL: 'loud' })).toThrow(/LOG_LEVEL/);
    expect(() => loadEnv({ ...base, DEPLOY_ENV: 'staging' })).toThrow(/DEPLOY_ENV/);
  });
});
