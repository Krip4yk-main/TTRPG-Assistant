import { and, count, desc, eq, gte, isNull, lte, ne, sql } from 'drizzle-orm';
import {
  DICE_BAG,
  chanceAtLeast,
  diceStats,
  partsToTerms,
  type DiceRollPart,
  type RollOutcome,
} from '@nri/shared';
import type { AppDeps } from '../app.js';
import { awardNow } from '../achievements/award.job.js';
import type { Db } from '../db/client.js';
import { gameMembers, gameRolls, gameSessions, games, userDiceStats } from '../db/schema/index.js';
import { logger } from '../lib/logger.js';

const HOUR = 3_600_000;
/** Кидок «поруч із сесією»: за стільки до початку чи після кінця незкасованої сесії гри. */
export const DICE_SESSION_MARGIN_MS = 12 * HOUR;
/** «Проти шансів»: шанс «стільки або більше» менший за це. */
export const DICE_ODDS_BELOW = 0.01;
/** Точні шанси не рахуються для дуже важких виразів (кубиків × граней). */
const ODDS_WEIGHT_MAX = 20_000;
export const DICE_BAG_FULL = (1 << DICE_BAG.length) - 1;
const DICE_HUNDRED = 100;

type Game = typeof games.$inferSelect;
type Deps = Pick<AppDeps, 'db' | 'env'> & Partial<Pick<AppDeps, 'realtime'>>;

/**
 * Зарахований кидок (План 55, «не дуже жорстко»): у грі є ще хтось (майстер і щонайменше один
 * активний учасник) і кидок поруч із незкасованою сесією гри (±12 год). Накрутку не караємо —
 * лише не рахуємо.
 */
export async function isCountedRoll(db: Db, game: Game, at: Date): Promise<boolean> {
  const [members] = await db
    .select({ n: count() })
    .from(gameMembers)
    .where(and(eq(gameMembers.gameId, game.id), isNull(gameMembers.leftAt)));
  if ((members?.n ?? 0) < 1) return false;
  const [near] = await db
    .select({ id: gameSessions.id })
    .from(gameSessions)
    .where(
      and(
        eq(gameSessions.gameId, game.id),
        ne(gameSessions.status, 'cancelled'),
        eq(gameSessions.historyOnly, false),
        lte(gameSessions.startsAt, new Date(at.getTime() + DICE_SESSION_MARGIN_MS)),
        gte(
          sql`DATE_ADD(${gameSessions.startsAt}, INTERVAL ${gameSessions.durationMinutes} MINUTE)`,
          new Date(at.getTime() - DICE_SESSION_MARGIN_MS),
        ),
      ),
    )
    .limit(1);
  return near !== undefined;
}

/** Біти `DICE_BAG` для кубиків кидка (зі знаком «+»). */
export function bagBits(parts: readonly DiceRollPart[]): number {
  let mask = 0;
  for (const p of parts) {
    if (p.kind !== 'dice' || p.sign !== 1) continue;
    const i = (DICE_BAG as readonly number[]).indexOf(p.sides);
    if (i >= 0) mask |= 1 << i;
  }
  return mask;
}

/** Чи вийшов результат із шансом «стільки або більше» < 1 % (важкі вирази — ні). */
export function againstOdds(parts: readonly DiceRollPart[], total: number): boolean {
  const terms = partsToTerms(parts);
  const weight = terms.reduce((s, t) => s + (t.kind === 'dice' ? t.count * t.sides : 0), 0);
  if (weight === 0 || weight > ODDS_WEIGHT_MAX) return false;
  return chanceAtLeast(diceStats(terms), total) < DICE_ODDS_BELOW;
}

export const popcount = (n: number): number => {
  let c = 0;
  for (let x = n; x; x &= x - 1) c++;
  return c;
};

/**
 * Лічильники кубиків людини після кидка; якщо з'явилося щось нове для ачівок — одразу
 * нагороджує (як навчання). Помилка тут кидка не ламає: щоденний прохід доповнить.
 */
export async function recordDiceFacts(
  deps: Deps,
  roll: {
    rollId: number;
    userId: number;
    game: Game;
    parts: readonly DiceRollPart[];
    total: number;
    outcome: RollOutcome | null;
    at: Date;
  },
): Promise<void> {
  const { userId, game, parts, total, outcome } = roll;
  // `datetime` без часток: MySQL округлює, і мить «здобуття» могла б опинитись у майбутньому.
  const at = new Date(Math.floor(roll.at.getTime() / 1000) * 1000);
  try {
    const counted = await isCountedRoll(deps.db, game, at);
    const changed = await deps.db.transaction(async (tx) => {
      const [ins] = await tx.insert(userDiceStats).ignore().values({ userId, firstAt: at });
      let fresh = ins.affectedRows > 0;
      if (!counted) return fresh;
      const [s] = await tx
        .select()
        .from(userDiceStats)
        .where(eq(userDiceStats.userId, userId))
        .for('update');
      if (!s) return fresh;
      const n = s.counted + 1;
      const mask = s.sidesMask | bagBits(parts);
      const patch: Partial<typeof userDiceStats.$inferInsert> = { counted: n, sidesMask: mask };
      if (!s.bagAt && mask === DICE_BAG_FULL) patch.bagAt = at;
      if (!s.hundredAt && n >= DICE_HUNDRED) patch.hundredAt = at;
      if (!s.critAt && outcome === 'crit') patch.critAt = at;
      if (!s.failAt && outcome === 'fail') patch.failAt = at;
      if (!s.oddsAt && againstOdds(parts, total)) patch.oddsAt = at;
      if (outcome && (!s.riseAt || !s.fallAt || !s.streakAt)) {
        // Попередні кидки цієї людини в цій грі (цей уже записано — він перший; пізніші паралельні не беремо).
        const prev = (
          await tx
            .select({ outcome: gameRolls.outcome })
            .from(gameRolls)
            .where(
              and(
                eq(gameRolls.gameId, game.id),
                eq(gameRolls.userId, userId),
                lte(gameRolls.id, roll.rollId),
              ),
            )
            .orderBy(desc(gameRolls.id))
            .limit(3)
        )
          .slice(1)
          .map((r) => r.outcome ?? null);
        if (!s.riseAt && outcome === 'crit' && prev[0] === 'fail') patch.riseAt = at;
        if (!s.fallAt && outcome === 'fail' && prev[0] === 'crit') patch.fallAt = at;
        if (!s.streakAt && outcome === 'crit' && prev[0] === 'crit' && prev[1] === 'crit') {
          patch.streakAt = at;
        }
      }
      fresh ||= [
        'bagAt',
        'hundredAt',
        'critAt',
        'failAt',
        'oddsAt',
        'riseAt',
        'fallAt',
        'streakAt',
      ].some((k) => k in patch);
      await tx.update(userDiceStats).set(patch).where(eq(userDiceStats.userId, userId));
      return fresh;
    });
    if (changed) await awardNow(deps, userId, 'dice');
  } catch (err) {
    logger.error({ err }, `dice: facts of user ${userId} failed`);
  }
}
