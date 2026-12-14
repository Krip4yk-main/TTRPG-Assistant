import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Request, RequestHandler } from 'express';
import { rateLimit } from 'express-rate-limit';
import { RedisStore } from 'rate-limit-redis';
import type { Redis } from 'ioredis';
import {
  DICE_ROLLS_PER_MINUTE,
  TESTER_REPORTS_PER_DAY,
  TESTER_REPORTS_PER_HOUR,
} from '@nri/shared';
import type { Env } from '../config/env.js';
import { HEALTH_AUTH_FAIL_MAX, HEALTH_AUTH_FAIL_WINDOW_SEC } from '../health/auth.js';
import { oauthNavErrorUrl } from '../auth/oauth-nav.js';
import { AppError } from './errors.js';

export const CSRF_COOKIE = 'nri_csrf';
export const CSRF_HEADER = 'x-csrf-token';
const UNSAFE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function csrfProtection(env: Pick<Env, 'NODE_ENV'>): RequestHandler {
  return (req, res, next) => {
    const cookie = req.cookies?.[CSRF_COOKIE] as string | undefined;
    if (req.method === 'GET' && !cookie) {
      res.cookie(CSRF_COOKIE, randomBytes(24).toString('base64url'), {
        httpOnly: false,
        sameSite: 'lax',
        secure: env.NODE_ENV === 'production',
        path: '/',
      });
    }
    if (UNSAFE.has(req.method) && !req.path.startsWith('/api/internal/')) {
      const header = req.get(CSRF_HEADER);
      if (!cookie || !header || header !== cookie) {
        next(new AppError(403, 'CSRF'));
        return;
      }
    }
    next();
  };
}

/** Чи містить запит дійсний `X-Internal-Key` (довжина — перед timingSafeEqual). */
export function hasValidInternalKey(req: Request, key: string): boolean {
  const given = Buffer.from(req.get('x-internal-key') ?? '');
  const expected = Buffer.from(key);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

function limiter(
  redis: Redis,
  prefix: string,
  windowSec: number,
  limit: number,
  skip?: (req: Request) => boolean,
  keyGenerator?: (req: Request) => string,
  opts: { skipSuccessfulRequests?: boolean; passOnStoreError?: boolean } = {},
): RequestHandler {
  return rateLimit({
    windowMs: windowSec * 1000,
    limit,
    skip,
    skipSuccessfulRequests: opts.skipSuccessfulRequests ?? false,
    passOnStoreError: opts.passOnStoreError ?? false,
    ...(keyGenerator ? { keyGenerator } : {}),
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    store: new RedisStore({
      prefix: `rl:${prefix}:`,
      sendCommand: (command: string, ...args: string[]) =>
        redis.call(command, ...args) as Promise<never>,
    }),
    handler: (req, res, next) => {
      // OAuth start/callback — навігація браузера: редирект замість JSON.
      const url = oauthNavErrorUrl(req, 'RATE_LIMITED');
      if (url) {
        res.redirect(url);
        return;
      }
      next(new AppError(429, 'RATE_LIMITED'));
    },
  });
}

/**
 * Dev-вхід за кодом на беті: ≤ 10 невдалих спроб за 15 хв з однієї IP (успішні не рахуються).
 * IP — `req.ip`, тобто з `X-Forwarded-For` лише за `TRUST_PROXY` > 0 (інакше — адреса проксі,
 * і ліміт спільний для всіх: суворіше, але не слабше).
 */
export const DEV_LOGIN_CODE_ATTEMPTS = 10;
export const DEV_LOGIN_CODE_WINDOW_SEC = 15 * 60;

/** Перевірки особистих текстів (`POST /api/text-check`): ≤ 60 за 5 хв на користувача. */
export const TEXT_CHECK_LIMIT = 60;
export const TEXT_CHECK_WINDOW_SEC = 300;

export const GUEST_REPORTS_PER_HOUR = 5;
export const TIME_POLLS_PER_HOUR = 10;
/** Відкриття сайту з міткою джерела (`POST /api/visits`): ≤ 60 на годину з однієї IP (оператори ділять адресу). */
export const VISITS_PER_HOUR = 60;
export const TIME_POLL_ANSWERS_PER_HOUR = 30;
export const DATA_EXPORTS_PER_HOUR = 5;

export const IMAGE_CHECK_MAX = 20;
export const IMAGE_CHECK_WINDOW_SEC = 3600;

function hasImageUrl(body: unknown): boolean {
  if (!body || typeof body !== 'object') return false;
  const { coverUrl, customUrl, logoUrl } = body as Record<string, unknown>;
  return [coverUrl, customUrl, logoUrl].some((v) => typeof v === 'string' && v.length > 0);
}

/**
 * Публічний ICS-фід (`/api/cal/<token>.ics`): ≤ 60 завантажень на годину на посилання й
 * ≤ 600 на годину з однієї IP (сервери Google/Apple/Outlook спільні для багатьох підписок).
 */
export const CAL_FEED_TOKEN_MAX = 60;
export const CAL_FEED_IP_MAX = 600;
export const CAL_FEED_WINDOW_SEC = 3600;

/** Ключ ліміту на посилання — хеш (у Redis не потрапляє сам токен). */
function calFeedKey(req: Request): string {
  const file = String(req.params.file ?? '');
  return `t:${createHash('sha256').update(file).digest('hex').slice(0, 32)}`;
}

export function rateLimiters(env: Env, redis: Redis) {
  return {
    // Бот із дійсним ключем не обмежується; запити з хибним ключем лишаються під лімітом.
    general: limiter(
      redis,
      'general',
      env.RATE_LIMIT_WINDOW_SEC,
      env.RATE_LIMIT_MAX,
      (req) => req.path.startsWith('/internal/') && hasValidInternalKey(req, env.INTERNAL_API_KEY),
    ),
    auth: limiter(redis, 'auth', env.RATE_LIMIT_WINDOW_SEC, env.RATE_LIMIT_AUTH_MAX),
    /**
     * Перевірки посилань на картинки (кожна — зовнішній запит): ≤ 20 на годину на користувача.
     * Монтується після сесії й розбору тіла; рахуються лише запити з непорожнім `coverUrl` (обкладинка гри), `customUrl` (аватар)
     * чи `logoUrl` (логотип спонсора)
     * (без сесії — пропуск: такий запит однаково відхилить `requireAuth`).
     */
    imageCheck: limiter(
      redis,
      'image',
      IMAGE_CHECK_WINDOW_SEC,
      IMAGE_CHECK_MAX,
      (req) => !req.user || !hasImageUrl(req.body),
      (req) => `u:${req.user!.userId}`,
    ),
    /** Монтується після сесії (без неї — пропуск: такий запит відхилить `requireAuth`). */
    textCheck: limiter(
      redis,
      'textcheck',
      TEXT_CHECK_WINDOW_SEC,
      TEXT_CHECK_LIMIT,
      (req) => !req.user,
      (req) => `u:${req.user!.userId}`,
    ),
    calFeedIp: limiter(redis, 'calip', CAL_FEED_WINDOW_SEC, CAL_FEED_IP_MAX),
    devLoginCode: limiter(
      redis,
      'devcode',
      DEV_LOGIN_CODE_WINDOW_SEC,
      DEV_LOGIN_CODE_ATTEMPTS,
      undefined,
      undefined,
      { skipSuccessfulRequests: true },
    ),
    /**
     * Невдалі спроби токена `/api/health/services` (401): ≤ 30 за 15 хв з однієї IP; успішні
     * запити (моніторинг з правильним токеном) не рахуються.
     */
    healthAuth: limiter(
      redis,
      'healthauth',
      HEALTH_AUTH_FAIL_WINDOW_SEC,
      HEALTH_AUTH_FAIL_MAX,
      undefined,
      undefined,
      // Redis лежить — ліміт пропускаємо: авторизований запит має отримати 200 зі станом
      // (зокрема `redis: down`), а не 500 від сховища ліміту.
      { skipSuccessfulRequests: true, passOnStoreError: true },
    ),
    /** «Спільний час»: створити ≤ 10 на годину, відповісти чи змінити ≤ 30 на годину з однієї IP. */
    timePollCreate: limiter(redis, 'tpcreate', 3600, TIME_POLLS_PER_HOUR),
    visit: limiter(redis, 'visit', 3600, VISITS_PER_HOUR),
    timePollAnswer: limiter(
      redis,
      'tpanswer',
      3600,
      TIME_POLL_ANSWERS_PER_HOUR,
      (req) => req.method === 'GET',
    ),
    /** Звернення без акаунта: ≤ 5 на годину з однієї IP. */
    guestReport: limiter(redis, 'guestreport', 3600, GUEST_REPORTS_PER_HOUR),
    /** «Завантажити мої дані»: ≤ 5 на годину на користувача. Монтується після сесії. */
    dataExport: limiter(
      redis,
      'export',
      3600,
      DATA_EXPORTS_PER_HOUR,
      (req) => !req.user,
      (req) => `u:${req.user!.userId}`,
    ),
    /** Кидки кубиків: ≤ `DICE_ROLLS_PER_MINUTE` за хвилину на користувача. Монтується після сесії. */
    diceRoll: limiter(
      redis,
      'dice',
      60,
      DICE_ROLLS_PER_MINUTE,
      (req) => !req.user,
      (req) => `u:${req.user!.userId}`,
    ),
    /** Звіти на dev: ≤ 10 на годину з однієї IP (гості теж надсилають). */
    testerReport: limiter(redis, 'tester', 3600, TESTER_REPORTS_PER_HOUR),
    /**
     * Відгуки поза dev (prod і local): ≤ 2 на добу на користувача. Монтується після сесії;
     * без сесії — пропуск (такий запит відхилить `requireAuth` з 401).
     */
    feedback: limiter(
      redis,
      'feedback',
      24 * 3600,
      TESTER_REPORTS_PER_DAY,
      (req) => !req.user,
      (req) => `u:${req.user!.userId}`,
    ),
    calFeedToken: limiter(
      redis,
      'caltok',
      CAL_FEED_WINDOW_SEC,
      CAL_FEED_TOKEN_MAX,
      undefined,
      calFeedKey,
    ),
  };
}

/**
 * Ліміт «одна дія за `ttlSec`» за ключем (атомарно, `SET NX EX`): `true` — дозволено (ключ
 * поставлено), `false` — ще не минуло. Для лімітів, які мають рахувати лише успішні дії
 * (перевірки доступу й стану — до виклику), напр. X-Card.
 */
export async function takeOnce(redis: Redis, key: string, ttlSec: number): Promise<boolean> {
  return (await redis.set(`rl:${key}`, '1', 'EX', ttlSec, 'NX')) === 'OK';
}

/** Знімає ліміт `takeOnce` (дія не вдалась — можна повторити одразу). */
export async function releaseOnce(redis: Redis, key: string): Promise<void> {
  await redis.del(`rl:${key}`);
}

/** Скільки секунд лишилось до кінця ліміту `takeOnce` (немає ключа чи без TTL — `fallbackSec`). */
export async function onceRemainingSec(
  redis: Redis,
  key: string,
  fallbackSec: number,
): Promise<number> {
  const ttl = await redis.ttl(`rl:${key}`);
  return ttl > 0 ? ttl : fallbackSec;
}
