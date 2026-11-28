import type { IncomingHttpHeaders } from 'node:http';
import type { Namespace, Server } from 'socket.io';
import { HEALTH_NAMESPACE, HEALTH_SNAPSHOT_EVENT } from '@nri/shared';
import type { AppDeps } from '../app.js';
import {
  bearerToken,
  HEALTH_AUTH_FAIL_MAX,
  HEALTH_AUTH_FAIL_WINDOW_SEC,
  healthTokenMatches,
} from '../health/auth.js';
import { createInternalProbe } from '../health/internal-probe.js';
import { buildHealthSnapshot } from '../health/snapshot.js';
import { logger } from '../lib/logger.js';

/** Підписників `/health` на інстанс — не більше (моніторинг і боти, не браузери користувачів). */
export const HEALTH_WS_MAX_CLIENTS = 20;
/** Redis: лічильник невдалих handshake з адреси (як ліміт 401 у `/api/health/services`). */
const FAIL_KEY_PREFIX = 'rl:healthws:';

/**
 * Адреса клієнта для ліміту невдалих спроб: як `req.ip` в Express — з `X-Forwarded-For` лише за
 * `TRUST_PROXY` > 0 (стільки проксі перед нами довірено), інакше — адреса з'єднання.
 */
export function handshakeIp(
  headers: IncomingHttpHeaders,
  remote: string,
  trustProxy: number,
): string {
  if (trustProxy <= 0) return remote;
  const xff = headers['x-forwarded-for'];
  const chain = (Array.isArray(xff) ? xff.join(',') : (xff ?? ''))
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const addrs = [...chain, remote];
  return addrs[Math.max(0, addrs.length - 1 - trustProxy)] ?? remote;
}

/** Токен handshake: `auth: { token }` (клієнти Socket.IO) або `Authorization: Bearer …`. */
function handshakeToken(auth: unknown, headers: IncomingHttpHeaders): string | null {
  const t = (auth as { token?: unknown } | null | undefined)?.token;
  if (typeof t === 'string' && t.length > 0) return t;
  return bearerToken(headers.authorization);
}

/**
 * Простір імен `/health` (План 25): авторизація `HEALTH_TOKEN`, одразу після підключення —
 * `health.snapshot`; далі сервер шле лише `health.changed` (від монітора змін). Без токена в env —
 * не монтується (`null`): клієнт отримає «Invalid namespace». Ping/pong і закриття неактивних —
 * стандартні Socket.IO.
 */
export function attachHealthNamespace(
  io: Server,
  deps: Pick<AppDeps, 'env' | 'db' | 'redis'>,
  { maxClients = HEALTH_WS_MAX_CLIENTS }: { maxClients?: number } = {},
): Namespace | null {
  const token = deps.env.HEALTH_TOKEN;
  if (!token) return null;
  const nsp = io.of(HEALTH_NAMESPACE);
  const probe = createInternalProbe(deps);
  const { redis } = deps;

  nsp.use((socket, next) => {
    void (async () => {
      const ip = handshakeIp(
        socket.handshake.headers,
        socket.handshake.address,
        deps.env.TRUST_PROXY,
      );
      const failKey = `${FAIL_KEY_PREFIX}${ip}`;
      const fails = Number(await redis.get(failKey));
      if (fails >= HEALTH_AUTH_FAIL_MAX) return next(new Error('RATE_LIMITED'));
      // Сесійні cookie не розглядаються взагалі — лише токен.
      if (
        !healthTokenMatches(handshakeToken(socket.handshake.auth, socket.handshake.headers), token)
      ) {
        // Вікно відраховується від першої невдачі (INCR зберігає TTL).
        await redis.set(failKey, '0', 'EX', HEALTH_AUTH_FAIL_WINDOW_SEC, 'NX');
        await redis.incr(failKey);
        return next(new Error('UNAUTHENTICATED'));
      }
      if (nsp.sockets.size >= maxClients) return next(new Error('TOO_MANY_CLIENTS'));
      next();
    })().catch(() => next(new Error('UNAUTHENTICATED')));
  });

  nsp.on('connection', (socket) => {
    // Запобіжник від гонки одночасних handshake (сокет додається до `nsp.sockets` не одразу
    // після middleware): зайвий — розриваємо.
    if (nsp.sockets.size > maxClients) {
      socket.disconnect(true);
      return;
    }
    void (async () => {
      const { internal } = await probe.read();
      const snap = await buildHealthSnapshot(deps, internal);
      if (socket.connected) socket.emit(HEALTH_SNAPSHOT_EVENT, snap);
    })().catch((err: unknown) => {
      logger.warn(
        { errName: err instanceof Error ? err.name : 'unknown' },
        '[realtime] health snapshot failed',
      );
    });
  });

  return nsp;
}
