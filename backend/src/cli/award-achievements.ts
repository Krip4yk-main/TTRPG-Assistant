import { pathToFileURL } from 'node:url';
import { runDailyAchievements } from '../achievements/award.job.js';
import { createDb } from '../db/client.js';
import { loadEnv } from '../config/env.js';
import { logger } from '../lib/logger.js';

/**
 * Порахувати ачівки всіх людей зараз, не чекаючи нічного проходу (після оновлення чи засівання
 * демо-даних). Повторний запуск нічого не дублює.
 */
async function main(): Promise<void> {
  const env = loadEnv(process.env);
  const { db, pool } = createDb(env.DATABASE_URL);
  try {
    logger.info(`people with new achievements: ${await runDailyAchievements({ db, env })}`);
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err: unknown) => {
    logger.error({ err }, 'award-achievements failed');
    process.exit(1);
  });
}
