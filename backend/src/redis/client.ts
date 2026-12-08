import { Redis } from 'ioredis';
import { logger } from '../lib/logger.js';

/** Не частіше за це логувати помилки одного клієнта: під час перезапуску Redis ioredis кидає їх щоспроби. */
export const REDIS_ERROR_LOG_EVERY_MS = 60_000;

/**
 * Обробник `error` для клієнта Redis (зокрема копій з `duplicate()` — обробники туди не переходять). Без нього
 * Node друкує «missing 'error' handler» на кожну невдалу спробу, а підключення до Redis відновлюється само.
 */
export function watchRedisErrors(client: Redis, name: string): Redis {
  let lastLoggedAt = 0;
  client.on('error', (err: Error) => {
    const now = Date.now();
    if (now - lastLoggedAt < REDIS_ERROR_LOG_EVERY_MS) return;
    lastLoggedAt = now;
    logger.warn(
      { err: { message: err.message, name: err.name }, client: name },
      '[redis] connection error',
    );
  });
  return client;
}

export function createRedis(url: string): Redis {
  return watchRedisErrors(new Redis(url, { maxRetriesPerRequest: 2 }), 'main');
}

export type { Redis };
