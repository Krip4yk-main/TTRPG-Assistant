import { timingSafeEqual } from 'node:crypto';
import { Router } from 'express';
import type { Request, RequestHandler, Response } from 'express';
import { eq } from 'drizzle-orm';
import { randomNonce, randomPKCECodeVerifier, randomState } from 'openid-client';
import { z, ZodError } from 'zod';
import {
  ACCOUNT_RESTORE_PATH,
  type AccountDeletedDetails,
  type AccountRestoredDto,
  type ErrorCode,
} from '@nri/shared';
import type { AppDeps } from '../app.js';
import { authIdentities, users } from '../db/schema/index.js';
import { AppError } from '../http/errors.js';
import { devLoginMode, devLoginRouter, warnDevLoginMisconfig } from './dev-login.js';
import { safeReturnTo, withReturnTo } from './return-to.js';
import { linkIdentity, resolveLogin } from './identity.service.js';
import { bootstrapOwner } from './owner-bootstrap.js';
import { eraseDeletedAccount, getMe } from '../users/users.service.js';
import { isErased } from '../users/restorable.js';
import {
  restorableAccount,
  restoreAccount,
  type DeletedAccountAccess,
} from '../users/restore.service.js';
import {
  dropRestoreGrant,
  issueRestoreGrant,
  readRestoreGrant,
  type RestoreGrant,
} from './restore-grant.js';
import { dropBanDataGrant } from '../appeals/ban-data-grant.js';
import { bannedError, issueBanAccess } from '../appeals/appeals.service.js';
import type { VerifiedIdentity } from './providers/provider.js';
import { verifyTelegramLogin } from './providers/telegram.js';
import { defaultOAuthProviders } from './providers/index.js';
import { logoutHandlers, requireAuth } from './session.middleware.js';
import {
  createSession,
  revokeAllUserSessions,
  revokeSession,
  setSessionCookie,
} from './session.service.js';
import { logger } from '../lib/logger.js';

const OAUTH_TTL_SEC = 10 * 60;
const OAUTH_COOKIE = 'nri_oauth';
const OAUTH_COOKIE_PATH = '/api/auth';

/** Query callback-запиту як є (code, state, iss, ...) — для перевірок у openid-client. */
const callbackParamsOf = (req: Request): URLSearchParams =>
  new URL(req.originalUrl, 'http://callback.invalid').searchParams;

/** Код помилки OAuth (`invalid_grant`) або назва claim, що не збігся, — без значень. */
const oauthReason = (cause: unknown, depth = 0): string | undefined => {
  if (typeof cause !== 'object' || cause === null || depth > 3) return undefined;
  const { body, claim, error } = cause as Record<string, unknown>;
  const inBody = typeof body === 'object' && body !== null ? Reflect.get(body, 'error') : undefined;
  const found = [error, inBody, claim].find((v) => typeof v === 'string');
  // Бібліотека загортає помилку: причина — глибше.
  if (found === undefined) return oauthReason((cause as { cause?: unknown }).cause, depth + 1);
  return /^[\w.:-]{1,64}$/.test(found as string) ? (found as string) : undefined;
};

/** Безпечне для логів зведення помилки провайдера: без code/verifier/секретів і тіл відповідей. */
const oauthErrSummary = (err: unknown) => {
  if (!(err instanceof Error)) return { message: String(err) };
  const code = (err as { code?: unknown }).code;
  return {
    name: err.name,
    code: typeof code === 'string' ? code : undefined,
    message: err.message,
    reason: oauthReason(err.cause),
  };
};

type UserRow = typeof users.$inferSelect;

type OAuthState = {
  codeVerifier: string;
  nonce: string;
  mode: 'login' | 'link';
  userId?: number;
  returnTo: string;
};

/** Сервіс стану (План 25), що відповідає OAuth-провайдеру входу. */
const oauthHealthId = (provider: string): string =>
  ({ google: 'google_oauth', discord: 'discord_api', telegram: 'telegram_login_widget' })[
    provider
  ] ?? provider;

// Поля Telegram Login Widget; id/auth_date можуть прийти числом (JSON) — приводимо до рядка.
const telegramBody = z
  .object({
    id: z.union([z.string(), z.number()]),
    first_name: z.string(),
    last_name: z.string().optional(),
    username: z.string().optional(),
    photo_url: z.string().optional(),
    auth_date: z.union([z.string(), z.number()]),
    hash: z.string(),
  })
  .catchall(z.union([z.string(), z.number()]))
  .transform((b) => {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(b)) if (v !== undefined) out[k] = String(v);
    return out;
  });

/**
 * Єдиний auth-роутер (монтується на `/api/auth`).
 * Якщо TELEGRAM_BOT_TOKEN не задано, Telegram-маршрути відповідають 404 NOT_FOUND —
 * функція «не налаштована» і не відрізняється від відсутньої.
 */
export function authRouter(deps: AppDeps): Router {
  const { env, db } = deps;
  const router = Router();
  const auth = requireAuth(deps);
  const logout = logoutHandlers(deps);

  router.post('/logout', auth, logout.logout);
  router.post('/logout-all', auth, logout.logoutAll);

  // Новий вхід завжди відкликає сесію, з якою прийшов запит (проти session fixation).
  const startSession = async (req: Request, res: Response, userId: number): Promise<void> => {
    if (req.sessionToken) await revokeSession(deps, req.sessionToken, req.user?.userId);
    const { token, expiresAt } = await createSession(deps, userId, {
      userAgent: req.get('user-agent'),
      ip: req.ip,
    });
    setSessionCookie(res, token, expiresAt, env);
    // Вхід в акаунт гасить дозволи, що могли лишитися в цьому браузері від іншого.
    await dropRestoreGrant(deps, req, res);
    await dropBanDataGrant(deps, req, res);
  };

  /** Дозвіл на відновлення видаленого акаунта (План 31): сесії немає, кука — в цього браузера. */
  const grantRestore = (
    req: Request,
    res: Response,
    u: UserRow,
    returnTo: unknown,
    telegramId?: string,
  ): Promise<void> =>
    issueRestoreGrant(deps, req, res, {
      userId: u.id,
      deletedAt: u.deletedAt?.getTime() ?? 0,
      returnTo,
      ...(telegramId !== undefined ? { telegramId } : {}),
    });

  /** JSON-входи (Telegram, dev): дозвіл і 409, за яким сайт веде на `/account/restore`. */
  const offerRestore = async (
    req: Request,
    res: Response,
    u: UserRow,
    telegramId?: string,
  ): Promise<never> => {
    await grantRestore(req, res, u, req.query.returnTo, telegramId);
    throw new AppError(409, 'ACCOUNT_DELETED', { restore: true } satisfies AccountDeletedDetails);
  };

  warnDevLoginMisconfig(env);
  if (devLoginMode(env)) router.use(devLoginRouter(deps, startSession, offerRestore));

  const requireTelegram: RequestHandler = (_req, _res, next) => {
    if (!env.TELEGRAM_BOT_TOKEN) throw new AppError(404, 'NOT_FOUND');
    next();
  };

  const verify = (body: unknown) => {
    if (!env.TELEGRAM_BOT_TOKEN) throw new AppError(404, 'NOT_FOUND');
    const data = telegramBody.parse(body);
    return verifyTelegramLogin(
      data,
      env.TELEGRAM_BOT_TOKEN,
      env.TELEGRAM_LOGIN_MAX_AGE_SEC,
      Math.floor(Date.now() / 1000),
    );
  };

  /**
   * Бутстрап власника — лише для ідентичності Telegram, підтвердженої підписом (віджет чи OpenID).
   * Його збій (наприклад, взаємне блокування) не має ламати сам вхід.
   */
  const telegramOwner = async (
    userId: number,
    identity: VerifiedIdentity,
    via: 'login' | 'link',
  ): Promise<void> => {
    if (identity.provider !== 'telegram') return;
    await bootstrapOwner(deps, userId, identity, via).catch((err: unknown) => {
      logger.error({ err }, 'owner bootstrap failed');
    });
  };

  router.post('/telegram', async (req, res) => {
    const identity = verify(req.body);
    const { userId } = await resolveLogin(deps, identity);
    const [u] = await db.select().from(users).where(eq(users.id, userId));
    if (!u || isErased(u)) throw new AppError(401, 'UNAUTHENTICATED');
    if (u.isBanned) throw await bannedError(deps, req, res, userId);
    if (u.status === 'deleted') await offerRestore(req, res, u, identity.subject);
    await telegramOwner(userId, identity, 'login');
    await startSession(req, res, userId);
    res.json({ user: await getMe(deps, userId) });
  });

  router.post('/telegram/link', requireTelegram, auth, async (req, res) => {
    const identity = verify(req.body);
    await linkIdentity(deps, req.user!.userId, identity);
    await telegramOwner(req.user!.userId, identity, 'link');
    const rows = await db
      .select({ provider: authIdentities.provider, displayName: authIdentities.displayName })
      .from(authIdentities)
      .where(eq(authIdentities.userId, req.user!.userId))
      .orderBy(authIdentities.id);
    res.json({ identities: rows });
  });

  // ---- Відновлення видаленого акаунта (План 31) ----
  /**
   * Дія за дозволом цього браузера. Остаточна відмова (404, бан) гасить його; тимчасова помилка —
   * ні. Забаненому — звичайна відмова бану з токеном апеляції.
   */
  const withRestoreGrant = async <T>(
    req: Request,
    res: Response,
    run: (grant: RestoreGrant, access: DeletedAccountAccess) => Promise<T>,
  ): Promise<T> => {
    res.setHeader('Cache-Control', 'no-store');
    const found = await readRestoreGrant(deps, req);
    try {
      if (!found) throw new AppError(404, 'NOT_FOUND');
      const { userId, deletedAt } = found.grant;
      return await run(found.grant, { userId, deletedAt, consume: found.consume });
    } catch (err) {
      if (!(err instanceof AppError)) throw err;
      await dropRestoreGrant(deps, req, res);
      if (found && err.code === 'ACCOUNT_BANNED') {
        throw await bannedError(deps, req, res, found.grant.userId);
      }
      throw err;
    }
  };

  router.get('/restore', async (req, res) => {
    res.json(await withRestoreGrant(req, res, (_, access) => restorableAccount(deps, access)));
  });

  router.post('/restore', async (req, res) => {
    const { grant, nicknameChanged } = await withRestoreGrant(req, res, async (g, access) => ({
      grant: g,
      ...(await restoreAccount(deps, access)),
    }));
    const { userId, telegramId, returnTo } = grant;
    if (telegramId !== undefined) {
      const identity = { provider: 'telegram' as const, subject: telegramId };
      await telegramOwner(userId, identity, 'login');
    }
    await startSession(req, res, userId);
    res.json({
      user: await getMe(deps, userId),
      returnTo: safeReturnTo(returnTo),
      nicknameChanged,
    } satisfies AccountRestoredDto);
  });

  router.post('/restore/erase', async (req, res) => {
    await withRestoreGrant(req, res, (_, access) => eraseDeletedAccount(deps, access));
    await dropRestoreGrant(deps, req, res);
    res.status(204).end();
  });

  router.delete('/restore', async (req, res) => {
    await dropRestoreGrant(deps, req, res);
    res.status(204).end();
  });

  // ---- OAuth (Google, Discord, Telegram) ----
  const providers = deps.oauthProviders ?? defaultOAuthProviders(env);
  const providerOf = (req: Request) => {
    const p = Object.hasOwn(providers, String(req.params.provider))
      ? providers[String(req.params.provider)]
      : undefined;
    if (!p) throw new AppError(404, 'NOT_FOUND');
    return p;
  };

  const oauthStart = async (req: Request, res: Response): Promise<void> => {
    const provider = providerOf(req);
    const q = z
      .object({ mode: z.enum(['login', 'link']).default('login') })
      .parse({ mode: req.query.mode });
    if (q.mode === 'link') {
      if (!req.user) throw new AppError(401, 'UNAUTHENTICATED');
      if (req.user.isBanned) {
        await revokeAllUserSessions(deps, req.user.userId);
        throw new AppError(403, 'ACCOUNT_BANNED');
      }
    }
    const state = randomState();
    const codeVerifier = randomPKCECodeVerifier();
    const nonce = randomNonce();
    // URL будуємо ДО запису state/куки: збій провайдера (discovery) не лишає слідів.
    let authUrl: URL;
    try {
      authUrl = await provider.createAuthorizationUrl({ state, codeVerifier, nonce });
    } catch (err) {
      logger.error(
        { provider: provider.id, error: oauthErrSummary(err) },
        `[oauth] ${provider.id}: authorization URL failed`,
      );
      // Discovery/мережа провайдера — позачергова перевірка (План 25).
      void deps.healthMonitor?.trigger(oauthHealthId(provider.id));
      throw new AppError(502, 'OAUTH_STATE_INVALID');
    }
    const entry: OAuthState = {
      codeVerifier,
      nonce,
      mode: q.mode,
      returnTo: safeReturnTo(req.query.returnTo),
      ...(q.mode === 'link' ? { userId: req.user!.userId } : {}),
    };
    await deps.redis.set(`oauth:${state}`, JSON.stringify(entry), 'EX', OAUTH_TTL_SEC);
    // Прив'язка state до браузера: проти login CSRF (чужий callback у браузері жертви).
    res.cookie(OAUTH_COOKIE, state, {
      httpOnly: true,
      secure: env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: OAUTH_COOKIE_PATH,
      maxAge: OAUTH_TTL_SEC * 1000,
    });
    res.redirect(authUrl.toString());
  };

  // start — top-level навігація: будь-яка AppError (401/403/404, невалідний mode)
  // віддається редиректом `/login?error=CODE&returnTo=…` (для `mode=link` — `/account?error=CODE`).
  router.get('/:provider/start', async (req, res) => {
    try {
      await oauthStart(req, res);
    } catch (err) {
      const code =
        err instanceof AppError ? err.code : err instanceof ZodError ? 'VALIDATION' : null;
      if (!code) throw err;
      // Без сесії на `/account` не потрапити — веде на логін.
      if (req.query.mode === 'link') {
        const base = code !== 'UNAUTHENTICATED' ? '/account' : '/login';
        return res.redirect(`${base}?error=${code}`);
      }
      res.redirect(withReturnTo(`/login?error=${code}`, req.query.returnTo));
    }
  });

  router.get('/:provider/callback', async (req, res) => {
    // Кука state очищається за будь-якого результату.
    res.clearCookie(OAUTH_COOKIE, { path: OAUTH_COOKIE_PATH });
    const { code, state, error } = req.query;
    // Запис state (якщо він ще є): режим потоку (без запису — login) і куди повернутися.
    let st: OAuthState | null = null;
    const flowOf = async (): Promise<Partial<OAuthState>> => {
      if (st) return st;
      if (typeof state !== 'string' || !state) return {};
      const raw = await deps.redis.get(`oauth:${state}`);
      if (!raw) return {};
      try {
        return (JSON.parse(raw) ?? {}) as Partial<OAuthState>;
      } catch {
        return {};
      }
    };
    /** `/login?error=…` з `returnTo` свого потоку (чужого браузера — без нього) чи `/account?error=…`. */
    const errorUrl = (flow: Partial<OAuthState>, errCode: string): string =>
      flow.mode === 'link'
        ? `/account?error=${errCode}`
        : withReturnTo(`/login?error=${errCode}`, boundOk() ? flow.returnTo : undefined);
    const fail = async (errCode: ErrorCode): Promise<void> => {
      res.redirect(errorUrl(await flowOf(), errCode));
    };
    const invalid = () => fail('OAUTH_STATE_INVALID');

    // Звіряємо з кукою ДО GETDEL: чужий callback не спалює і не використовує state.
    // (Невідповідність кладе state недоступним лише для цього браузера; запис у Redis
    // залишається до TTL — ініціатор все ще може завершити потік у своєму браузері.)
    const bound = (req.cookies as Record<string, unknown> | undefined)?.[OAUTH_COOKIE];
    const boundOk = (): boolean => {
      if (typeof bound !== 'string' || typeof state !== 'string' || !state) return false;
      const a = Buffer.from(bound);
      const b = Buffer.from(state);
      return a.length === b.length && timingSafeEqual(a, b);
    };
    let provider;
    try {
      provider = providerOf(req);
    } catch (err) {
      if (err instanceof AppError) return fail(err.code);
      throw err;
    }
    // Провайдер повернув помилку (`?error=access_denied` — користувач скасував).
    if (typeof error === 'string' && error) {
      const flow = await flowOf();
      if (boundOk()) await deps.redis.del(`oauth:${state as string}`);
      const errCode: ErrorCode =
        error === 'access_denied' ? 'OAUTH_CANCELLED' : 'OAUTH_STATE_INVALID';
      return res.redirect(errorUrl(flow, errCode));
    }
    if (typeof code !== 'string' || typeof state !== 'string' || !code || !state) return invalid();
    if (!boundOk()) return invalid();
    // GETDEL: запис одноразовий навіть при паралельних callback-ах.
    const raw = await deps.redis.getdel(`oauth:${state}`);
    if (!raw) return invalid();
    st = JSON.parse(raw) as OAuthState;
    if (st.mode === 'link' && req.user?.userId !== st.userId) return invalid();

    let identity;
    try {
      identity = await provider.exchange({
        callbackParams: callbackParamsOf(req),
        codeVerifier: st.codeVerifier,
        state,
        nonce: st.nonce,
      });
    } catch (err) {
      logger.error(
        { provider: provider.id, error: oauthErrSummary(err) },
        `[oauth] ${provider.id}: code exchange failed`,
      );
      // Збій може бути й на боці провайдера: перевірка з придушенням (≤ 1 на 10 с).
      void deps.healthMonitor?.trigger(oauthHealthId(provider.id));
      return invalid();
    }
    try {
      if (st.mode === 'link') {
        await linkIdentity(deps, st.userId!, identity);
        await telegramOwner(st.userId!, identity, 'link');
        return res.redirect(safeReturnTo(st.returnTo));
      }
      const { userId } = await resolveLogin(deps, identity);
      const [u] = await db.select().from(users).where(eq(users.id, userId));
      if (!u || isErased(u)) return res.redirect(errorUrl(st, 'UNAUTHENTICATED'));
      if (u.isBanned) {
        const { appealToken, appealSent, appealStatus } = await issueBanAccess(
          deps,
          req,
          res,
          userId,
        );
        const sent = appealSent ? `&sent=1&appealStatus=${appealStatus}` : '';
        return res.redirect(
          withReturnTo(`/login?error=ACCOUNT_BANNED&appeal=${appealToken}${sent}`, st.returnTo),
        );
      }
      if (u.status === 'deleted') {
        const telegramId = identity.provider === 'telegram' ? identity.subject : undefined;
        await grantRestore(req, res, u, st.returnTo, telegramId);
        return res.redirect(withReturnTo(ACCOUNT_RESTORE_PATH, st.returnTo));
      }
      await telegramOwner(userId, identity, 'login');
      await startSession(req, res, userId);
      return res.redirect(
        u.status === 'pending'
          ? withReturnTo('/complete-profile', st.returnTo)
          : safeReturnTo(st.returnTo),
      );
    } catch (err) {
      // Top-level навігація: будь-яка AppError віддається редиректом, не JSON.
      if (err instanceof AppError) return res.redirect(errorUrl(st, err.code));
      throw err;
    }
  });

  return router;
}
