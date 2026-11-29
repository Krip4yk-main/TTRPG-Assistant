import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { and, eq, inArray } from 'drizzle-orm';
import { createDb } from '../db/client.js';
import type { Db } from '../db/client.js';
import { gameSessions, games } from '../db/schema/index.js';
import { logger } from '../lib/logger.js';

/** Слот гри-ваншота: що показує пошук (`games`) і що має єдина сесія. */
export type OneshotSlot = {
  startsAt: Date | null;
  durationMinutes: number;
  startWindowMinutes: number | null;
  ruleStartsAt: Date | null;
};

/** Запис звіту: гра, її слот «було» й «стане» (= слот єдиної сесії). */
export type OneshotFix = { gameId: number; sessionId: number; was: OneshotSlot; will: OneshotSlot };

const same = (a: Date | null, b: Date | null): boolean =>
  (a?.getTime() ?? null) === (b?.getTime() ?? null);

const slotsEqual = (a: OneshotSlot, b: OneshotSlot): boolean =>
  same(a.startsAt, b.startsAt) &&
  a.durationMinutes === b.durationMinutes &&
  a.startWindowMinutes === b.startWindowMinutes &&
  same(a.ruleStartsAt, b.ruleStartsAt);

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/**
 * Одна гра під блокуванням: ваншот у `recruiting`/`started` з рівно однією сесією `scheduled`,
 * яку перенесено (`rescheduled=1`), і слот гри чи сесії розійшовся → що зміниться; інакше `null`.
 * Інші сесії (скасовані, завершені) не заважають: «єдина незавершена» — це одна `scheduled`;
 * але якщо є ще й завершена — ваншот уже зіграно, гру не чіпаємо.
 */
async function planOne(tx: Tx, gameId: number): Promise<OneshotFix | null> {
  const [game] = await tx.select().from(games).where(eq(games.id, gameId)).for('update');
  if (!game || game.kind !== 'oneshot') return null;
  if (game.status !== 'recruiting' && game.status !== 'started') return null;
  const sessions = await tx
    .select()
    .from(gameSessions)
    .where(eq(gameSessions.gameId, gameId))
    .for('update');
  const scheduled = sessions.filter((s) => s.status === 'scheduled');
  if (scheduled.length !== 1 || sessions.some((s) => s.status === 'done')) return null;
  const s = scheduled[0]!;
  if (!s.rescheduled) return null;
  const was: OneshotSlot = {
    startsAt: game.startsAt,
    durationMinutes: game.durationMinutes,
    startWindowMinutes: game.startWindowMinutes,
    ruleStartsAt: s.ruleStartsAt,
  };
  const will: OneshotSlot = {
    startsAt: s.startsAt,
    durationMinutes: s.durationMinutes,
    startWindowMinutes: s.startWindowMinutes,
    ruleStartsAt: s.startsAt,
  };
  if (slotsEqual(was, will)) return null;
  return { gameId, sessionId: s.id, was, will };
}

/**
 * Разове виправлення ваншотів, дата яких розійшлася з єдиною сесією після перенесення: гра й
 * слот сесії (`rule_starts_at`) ← сесія. RSVP, статуси й `updatedAt` гри та сесії не чіпаємо.
 * Без `apply` — лише звіт. Кожна гра — окрема транзакція з блокуванням і повторною перевіркою,
 * тож повторний запуск нічого не змінює; збій однієї гри (наприклад, зайнятий слот) не
 * зупиняє решту й повертається в `failed`.
 */
export async function fixOneshotDates(
  db: Db,
  opts: { apply: boolean },
): Promise<{ fixes: OneshotFix[]; failed: { gameId: number; error: string }[] }> {
  const candidates = await db
    .select({ id: games.id })
    .from(games)
    .where(and(eq(games.kind, 'oneshot'), inArray(games.status, ['recruiting', 'started'])));
  const fixes: OneshotFix[] = [];
  const failed: { gameId: number; error: string }[] = [];
  for (const { id } of candidates) {
    try {
      const fix = await db.transaction(async (tx) => {
        const plan = await planOne(tx, id);
        if (!plan || !opts.apply) return plan;
        const [g] = await tx
          .select({ updatedAt: games.updatedAt })
          .from(games)
          .where(eq(games.id, id));
        const [ss] = await tx
          .select({ updatedAt: gameSessions.updatedAt })
          .from(gameSessions)
          .where(eq(gameSessions.id, plan.sessionId));
        await tx
          .update(games)
          .set({
            startsAt: plan.will.startsAt,
            durationMinutes: plan.will.durationMinutes,
            startWindowMinutes: plan.will.startWindowMinutes,
            updatedAt: g!.updatedAt,
          })
          .where(eq(games.id, id));
        await tx
          .update(gameSessions)
          .set({ ruleStartsAt: plan.will.ruleStartsAt, updatedAt: ss!.updatedAt })
          .where(eq(gameSessions.id, plan.sessionId));
        return plan;
      });
      if (fix) fixes.push(fix);
    } catch (err) {
      failed.push({ gameId: id, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return { fixes, failed };
}

const iso = (d: Date | null): string => (d ? d.toISOString() : 'null');
const slotText = (s: OneshotSlot): string =>
  `start=${iso(s.startsAt)} duration=${s.durationMinutes} window=${s.startWindowMinutes ?? 'null'} slot=${iso(s.ruleStartsAt)}`;

async function main(): Promise<void> {
  if (existsSync('.env')) process.loadEnvFile('.env');
  const apply = process.argv.slice(2).includes('--apply');
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is required');
  const { db, pool } = createDb(url);
  try {
    const { fixes, failed } = await fixOneshotDates(db, { apply });
    for (const f of fixes) {
      logger.info(`game ${f.gameId}: was ${slotText(f.was)} -> will ${slotText(f.will)}`);
    }
    for (const f of failed) logger.error(`game ${f.gameId}: skipped, ${f.error}`);
    logger.info(
      `${apply ? 'fixed' : 'would fix (report only, pass --apply)'}: ${fixes.length}, failed: ${failed.length}`,
    );
    if (failed.length) process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err: unknown) => {
    logger.error({ err }, 'fix-oneshot-dates failed');
    process.exit(1);
  });
}
