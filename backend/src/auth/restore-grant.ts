import { randomBytes } from 'node:crypto';
import type { Request, Response } from 'express';
import type { AppDeps } from '../app.js';
import { safeReturnTo } from './return-to.js';
import { hashToken } from './session.service.js';

const TTL_SEC = 10 * 60;
export const RESTORE_COOKIE = 'nri_restore';
const COOKIE_PATH = '/api/auth';

type Deps = Pick<AppDeps, 'env' | 'redis'>;

/** Дозвіл на відновлення чи стирання видаленого акаунта (План 31). */
export type RestoreGrant = {
  userId: number;
  /** Саме це видалення (мс): дозвіл не діє після відновлення й нового видалення. */
  deletedAt: number;
  returnTo: string;
  /** Telegram id, якщо вхід підтверджено підписом віджета, — для бутстрапу власника. */
  telegramId?: string;
};

const grantKey = (hash: string) => `restore:${hash}`;

function keyOf(req: Request): string | null {
  const token = (req.cookies as Record<string, unknown> | undefined)?.[RESTORE_COOKIE];
  return typeof token === 'string' && token && token.length <= 128
    ? grantKey(hashToken(token))
    : null;
}

/** Видає дозвіл: токен — лише в куці цього браузера, у Redis — його хеш; попередній гаситься. */
export async function issueRestoreGrant(
  { env, redis }: Deps,
  req: Request,
  res: Response,
  grant: Omit<RestoreGrant, 'returnTo'> & { returnTo: unknown },
): Promise<void> {
  const previous = keyOf(req);
  if (previous) await redis.del(previous);
  const token = randomBytes(32).toString('base64url');
  const entry: RestoreGrant = { ...grant, returnTo: safeReturnTo(grant.returnTo) };
  await redis.set(grantKey(hashToken(token)), JSON.stringify(entry), 'EX', TTL_SEC);
  res.cookie(RESTORE_COOKIE, token, {
    httpOnly: true,
    secure: env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: COOKIE_PATH,
    maxAge: TTL_SEC * 1000,
  });
}

/** Дозвіл із куки запиту й `consume` — атомарне гасіння (`false` — уже погашено). */
export async function readRestoreGrant(
  { redis }: Pick<Deps, 'redis'>,
  req: Request,
): Promise<{ grant: RestoreGrant; consume: () => Promise<boolean> } | null> {
  const key = keyOf(req);
  if (!key) return null;
  const raw = await redis.get(key);
  if (!raw) return null;
  return {
    grant: JSON.parse(raw) as RestoreGrant,
    consume: async () => (await redis.getdel(key)) !== null,
  };
}

/** Скасовує дозвіл цього браузера: ключ і куку прибрано. */
export async function dropRestoreGrant(
  { redis }: Pick<Deps, 'redis'>,
  req: Request,
  res: Response,
): Promise<void> {
  const key = keyOf(req);
  if (!key) return;
  res.clearCookie(RESTORE_COOKIE, { path: COOKIE_PATH });
  await redis.del(key);
}
