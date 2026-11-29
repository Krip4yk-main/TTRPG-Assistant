import { existsSync } from 'node:fs';
import { createDb } from '../db/client.js';
import { logger } from '../lib/logger.js';
import { banWipeReport } from '../moderation/ban-wipe.js';
import { dbErrorCode } from '../text-guard/alerts.js';

/** Звіт про стирання за постійними банами (`npm run ban-wipe:report`): лише id і дати, без змін. */
async function main(): Promise<void> {
  if (existsSync('.env')) process.loadEnvFile('.env');
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is required');
  const { db, pool } = createDb(url);
  const iso = (d: Date | null) => d?.toISOString() ?? '-';
  try {
    const rows = await banWipeReport(db);
    for (const r of rows) {
      logger.info(
        `user ${r.userId}: ${r.state}, banned ${iso(r.startsAt)}, ` +
          `notified ${iso(r.wipeNotifiedAt)}, wipe ${iso(r.wipeAt)}`,
      );
    }
    const due = rows.filter((r) => r.state === 'due').length;
    logger.info(`permanent bans: ${rows.length}, due now: ${due} (report only)`);
  } finally {
    await pool.end();
  }
}

main().catch((err: unknown) => {
  logger.error({ code: dbErrorCode(err) }, 'ban-wipe report failed');
  process.exit(1);
});
