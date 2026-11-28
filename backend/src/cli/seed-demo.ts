import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { createDb } from '../db/client.js';
import { hashSeed } from './demo/random.js';
import { DEFAULT_SEED, dbHostOf, seedDemo } from './demo/seed.js';
import { logger } from '../lib/logger.js';

interface Args {
  reset: boolean;
  allowRemote: boolean;
  scale: number;
  seed: number;
}

function parseArgs(argv: string[]): Args {
  const value = (name: string): string | undefined => {
    const i = argv.findIndex((a) => a === `--${name}` || a.startsWith(`--${name}=`));
    if (i < 0) return undefined;
    const a = argv[i]!;
    const v = a.includes('=') ? a.slice(a.indexOf('=') + 1) : argv[i + 1];
    if (v === undefined || v === '' || v.startsWith('--'))
      throw new Error(`--${name} needs a value`);
    return v;
  };
  const scale = Number(value('scale') ?? '1');
  if (!Number.isFinite(scale) || scale <= 0 || scale > 5)
    throw new Error('--scale must be in (0, 5]');
  const seedArg = value('seed');
  const seed =
    seedArg === undefined
      ? DEFAULT_SEED
      : /^\d+$/.test(seedArg)
        ? Number(seedArg)
        : hashSeed(seedArg);
  return {
    reset: argv.includes('--reset'),
    allowRemote: argv.includes('--allow-remote'),
    scale,
    seed,
  };
}

/**
 * `npm run seed:demo -w backend [-- --reset] [--scale=1] [--seed=…] [--allow-remote]`: демо-дані для локальної
 * розробки (див. `demo/seed.ts`). Лише NODE_ENV=development, не тестова й локальна БД (інакше — `--allow-remote`); URL не друкує.
 */
async function main(): Promise<void> {
  if (existsSync('.env')) process.loadEnvFile('.env');
  const args = parseArgs(process.argv.slice(2));
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is required');
  const { db, pool } = createDb(url);
  try {
    const started = Date.now();
    // Лише хост (без облікових даних) — для перевірки «локальна БД».
    const res = await seedDemo(db, {
      ...args,
      dbHost: dbHostOf(url),
      publicBaseUrl: process.env.PUBLIC_BASE_URL,
      log: (m) => logger.info(m),
    });
    const seconds = Number(((Date.now() - started) / 1000).toFixed(1));
    logger.info({ seconds }, `seed-demo done in ${seconds} s`);
    logger.info({ counts: res.counts }, 'rows per table (whole DB)');
    if (res.ratingIssues.length) {
      logger.warn(
        { ratingIssues: res.ratingIssues.slice(0, 5) },
        `rating snapshots: ${res.ratingIssues.length} ISSUES`,
      );
    } else logger.info('rating snapshots: consistent');
    if (res.ownerId !== null) logger.info(`owner games: ${res.ownerGameIds.length}`);
    // Канали демо-ігор — http-посилання на сторінку 404 (dev): форма гри приймає лише https.
    logger.info(
      'NOTE: demo games have channel links to PUBLIC_BASE_URL/demo/… (http in dev, they open the 404 page). ' +
        'The game editor accepts only https links: replace or remove them before saving such a game.',
    );
    logger.info(
      { accounts: res.accounts.map((a) => ({ nickname: a.nickname, label: a.label })) },
      'accounts to try (dev-login by nickname)',
    );
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err: unknown) => {
    logger.error(`seed-demo: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
