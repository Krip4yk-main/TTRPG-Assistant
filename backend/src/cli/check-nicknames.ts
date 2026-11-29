import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { and, asc, eq, gt, inArray, isNotNull, isNull } from 'drizzle-orm';
import { checkNickname, type GuardCategory, type GuardVerdict } from '@nri/shared/text-guard';
import { createDb } from '../db/client.js';
import type { Db } from '../db/client.js';
import { textAlerts, users } from '../db/schema/index.js';
import { logger } from '../lib/logger.js';
import { dbErrorCode, nicknameTarget, reconcileTextAlerts } from '../text-guard/alerts.js';

/** Рядок звіту: без самого ніка (журнал зберігається) — людину видно за `publicId`. */
export type NicknameFinding = {
  userId: number;
  publicId: string;
  verdict: Exclude<GuardVerdict, 'ok'>;
  categories: GuardCategory[];
};

const BATCH = 500;

/**
 * Перевірка наявних ніків активних користувачів. Без `apply` — лише звіт; з `apply` на кожен
 * підозрілий чи заборонений нік — тривога (та сама вдруге не створюється; нік не змінюється), а
 * чинна тривога про нік, який за новим словником уже підходить, закривається (`relaxed`).
 */
export async function checkNicknames(
  db: Db,
  opts: { apply: boolean },
): Promise<{
  checked: number;
  found: NicknameFinding[];
  raised: number;
  relaxed: number;
  failed: { publicId: string; code: string }[];
}> {
  const found: NicknameFinding[] = [];
  const failed: { publicId: string; code: string }[] = [];
  let checked = 0;
  let raised = 0;
  let relaxed = 0;
  for (let after = 0; ;) {
    const rows = await db
      .select({ id: users.id, publicId: users.publicId, nickname: users.nickname })
      .from(users)
      .where(and(gt(users.id, after), eq(users.status, 'active'), isNotNull(users.nickname)))
      .orderBy(asc(users.id))
      .limit(BATCH);
    const active = rows.length
      ? await db
          .select({ entityId: textAlerts.entityId })
          .from(textAlerts)
          .where(
            and(
              eq(textAlerts.source, 'nickname'),
              isNull(textAlerts.supersededAt),
              inArray(
                textAlerts.entityId,
                rows.map((r) => r.id),
              ),
            ),
          )
      : [];
    const alerted = new Set(active.map((a) => a.entityId));
    for (const u of rows) {
      const { verdict, reasons } = checkNickname(u.nickname!);
      if (verdict !== 'ok') {
        found.push({
          userId: u.id,
          publicId: u.publicId,
          verdict,
          categories: [...new Set(reasons.map((r) => r.category))],
        });
      } else if (alerted.has(u.id)) relaxed++;
      else continue;
      if (!opts.apply) continue;
      try {
        raised += await reconcileTextAlerts(db, nicknameTarget(u.id));
      } catch (err) {
        failed.push({ publicId: u.publicId, code: dbErrorCode(err) });
      }
    }
    checked += rows.length;
    if (rows.length < BATCH) return { checked, found, raised, relaxed, failed };
    after = rows[rows.length - 1]!.id;
  }
}

async function main(): Promise<void> {
  if (existsSync('.env')) process.loadEnvFile('.env');
  const apply = process.argv.slice(2).includes('--apply');
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is required');
  const { db, pool } = createDb(url);
  try {
    const { checked, found, raised, relaxed, failed } = await checkNicknames(db, { apply });
    for (const f of found) {
      logger.info(
        `user ${f.userId} (/users/${f.publicId}): ${f.verdict}, ${f.categories.join(', ')}`,
      );
    }
    for (const f of failed) logger.error(`user ${f.publicId}: skipped, ${f.code}`);
    logger.info(
      `checked: ${checked}, found: ${found.length}, no longer suspect: ${relaxed}, ` +
        (apply
          ? `alerts created: ${raised}, failed: ${failed.length}`
          : 'report only, pass --apply to create alerts'),
    );
    if (failed.length) process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err: unknown) => {
    logger.error({ code: dbErrorCode(err) }, 'check-nicknames failed');
    process.exit(1);
  });
}
