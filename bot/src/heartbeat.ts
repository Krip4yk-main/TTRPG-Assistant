import type { BackendClient } from './api/backend-client.js';
import { logger } from './lib/logger.js';

/** Як часто бот шле сигнал життя (бекенд вважає бота `down` без сигналу понад 90 с). */
export const HEARTBEAT_EVERY_MS = 30_000;

/**
 * Сигнал життя бота в бекенд (План 25): одразу й далі раз на `everyMs`, лише поки працює long
 * polling (`isRunning`). Збій — лише лог (debug: бекенд міг перезапускатися), без зупинки бота.
 */
export function startHeartbeat(opts: {
  client: Pick<BackendClient, 'heartbeat'>;
  isRunning: () => boolean;
  everyMs?: number;
}): { stop(): void } {
  const beat = (): void => {
    if (!opts.isRunning()) return;
    opts.client.heartbeat().catch((err: unknown) => {
      logger.debug(
        { errName: err instanceof Error ? err.name : 'unknown' },
        'heartbeat to backend failed',
      );
    });
  };
  beat();
  const timer = setInterval(beat, opts.everyMs ?? HEARTBEAT_EVERY_MS);
  timer.unref();
  return { stop: () => clearInterval(timer) };
}
