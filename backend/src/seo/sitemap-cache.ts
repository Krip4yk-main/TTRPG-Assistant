import type { AppDeps } from '../app.js';
import { logger } from '../lib/logger.js';

export const SITEMAP_KEY = 'seo:sitemap';

/** Скидає кеш карти сайту (видалений профіль не має лишатись у ній); збій не валить виклик. */
export async function evictSitemap(deps: Pick<AppDeps, 'redis'>): Promise<void> {
  try {
    await deps.redis.del(SITEMAP_KEY);
  } catch (err) {
    logger.error({ err }, 'sitemap cache eviction failed');
  }
}
