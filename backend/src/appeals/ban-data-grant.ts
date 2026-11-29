import { randomBytes } from 'node:crypto';
import type { Request, Response } from 'express';
import { eq } from 'drizzle-orm';
import type { AppDeps } from '../app.js';
import { hashToken } from '../auth/session.service.js';
import { users } from '../db/schema/index.js';

const TTL_SEC = 30 * 60;
export const BAN_DATA_COOKIE = 'nri_ban_data';
const COOKIE_PATH = '/api';

type Deps = Pick<AppDeps, 'db' | 'env' | 'redis'>;

/**
 * Дозвіл забаненого на дії з власними даними (План 38) — лише для `/api/appeals/data`. Окремий від
 * токена апеляції: той буває в адресі сторінки (вхід через OAuth), а стирання незворотне.
 */
export type BanDataGrant = {
  userId: number;
  /** Саме цей період бану: після розбану й нового бану дозвіл не діє. */
  banEpoch: number;
};

const grantKey = (hash: string) => `bandata:${hash}`;

function keyOf(req: Request): string | null {
  const token = (req.cookies as Record<string, unknown> | undefined)?.[BAN_DATA_COOKIE];
  return typeof token === 'string' && token && token.length <= 128
    ? grantKey(hashToken(token))
    : null;
}

/** Видає дозвіл: токен — лише в куці цього браузера, у Redis — його хеш; попередній гаситься. */
export async function issueBanDataGrant(
  { db, env, redis }: Deps,
  req: Request,
  res: Response,
  userId: number,
): Promise<void> {
  const [u] = await db.select({ banEpoch: users.banEpoch }).from(users).where(eq(users.id, userId));
  if (!u) return;
  const previous = keyOf(req);
  if (previous) await redis.del(previous);
  const token = randomBytes(32).toString('base64url');
  const grant: BanDataGrant = { userId, banEpoch: u.banEpoch };
  await redis.set(grantKey(hashToken(token)), JSON.stringify(grant), 'EX', TTL_SEC);
  res.cookie(BAN_DATA_COOKIE, token, {
    httpOnly: true,
    secure: env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: COOKIE_PATH,
    maxAge: TTL_SEC * 1000,
  });
}

/** Дозвіл із куки запиту й `consume` — атомарне гасіння (`false` — уже погашено). */
export async function readBanDataGrant(
  { redis }: Pick<Deps, 'redis'>,
  req: Request,
): Promise<{ grant: BanDataGrant; consume: () => Promise<boolean> } | null> {
  const key = keyOf(req);
  if (!key) return null;
  const raw = await redis.get(key);
  if (!raw) return null;
  return {
    grant: JSON.parse(raw) as BanDataGrant,
    consume: async () => (await redis.getdel(key)) !== null,
  };
}

/** Скасовує дозвіл цього браузера: ключ і куку прибрано. */
export async function dropBanDataGrant(
  { redis }: Pick<Deps, 'redis'>,
  req: Request,
  res: Response,
): Promise<void> {
  const key = keyOf(req);
  if (!key) return;
  res.clearCookie(BAN_DATA_COOKIE, { path: COOKIE_PATH });
  await redis.del(key);
}
