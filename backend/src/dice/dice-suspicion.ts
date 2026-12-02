import { count, eq, gte, sql } from 'drizzle-orm';
import type { DiceSuspicionReason } from '@nri/shared';
import type { AppDeps } from '../app.js';
import { diceAlerts, gameRolls, games } from '../db/schema/index.js';
import { notifyStaff } from '../moderation/guest-reports.js';
import {
  emitNotificationsNew,
  type NotificationRow,
} from '../notifications/notifications.service.js';
import { DICE_SESSION_MARGIN_MS } from './dice-facts.js';

const DAY = 86_400_000;
/** Стільки кидків однієї людини в грі за добу — схоже на накрутку. */
export const DICE_SPAM_PER_DAY = 300;
/** Стільки кидків за добу без жодного поруч із сесією — теж. */
export const DICE_OFF_SESSION_PER_DAY = 100;
/** Про ту саму гру — не частіше. */
const ALERT_EVERY_MS = 7 * DAY;

/**
 * Щоденно (План 55): кидки, схожі на накрутку ачівок, — сповіщення адміну й власнику з
 * поясненням. Людині нічого не кажемо й нічого не забираємо: рішення — за людьми.
 */
export async function checkDiceSuspicion(
  deps: Pick<AppDeps, 'db' | 'env'> & Partial<Pick<AppDeps, 'realtime'>>,
  now = new Date(),
): Promise<number> {
  const since = new Date(now.getTime() - DAY);
  const margin = Math.round(DICE_SESSION_MARGIN_MS / 60_000);
  const near = sql<number>`SUM(EXISTS (
    SELECT 1 FROM game_sessions s
    WHERE s.game_id = ${gameRolls.gameId} AND s.status <> 'cancelled'
      AND s.starts_at <= DATE_ADD(${gameRolls.createdAt}, INTERVAL ${margin} MINUTE)
      AND DATE_ADD(s.starts_at, INTERVAL s.duration_minutes + ${margin} MINUTE) >= ${gameRolls.createdAt}
  ))`;
  const rows = await deps.db
    .select({ gameId: gameRolls.gameId, n: count(), near })
    .from(gameRolls)
    .where(gte(gameRolls.createdAt, since))
    .groupBy(gameRolls.gameId, gameRolls.userId)
    .having(sql`COUNT(*) >= ${DICE_OFF_SESSION_PER_DAY}`);
  const worst = new Map<number, { n: number; reason: DiceSuspicionReason }>();
  for (const r of rows) {
    const reason: DiceSuspicionReason | null =
      r.n >= DICE_SPAM_PER_DAY ? 'roll_spam' : Number(r.near) === 0 ? 'off_session' : null;
    if (!reason) continue;
    const prev = worst.get(r.gameId);
    if (!prev || r.n > prev.n) worst.set(r.gameId, { n: r.n, reason });
  }
  const created: NotificationRow[] = [];
  let alerted = 0;
  for (const [gameId, { n, reason }] of worst) {
    const rows = await deps.db.transaction(async (tx) => {
      const [g] = await tx.select({ title: games.title }).from(games).where(eq(games.id, gameId));
      if (!g) return [];
      const [last] = await tx
        .select()
        .from(diceAlerts)
        .where(eq(diceAlerts.gameId, gameId))
        .for('update');
      if (last && now.getTime() - last.alertedAt.getTime() < ALERT_EVERY_MS) return [];
      await tx
        .insert(diceAlerts)
        .values({ gameId, alertedAt: now })
        .onDuplicateKeyUpdate({ set: { alertedAt: now } });
      return notifyStaff(deps, tx, ['admin', 'owner'], {
        type: 'game.dice_suspicious',
        params: { gameId, gameTitle: g.title, count: n, diceReason: reason },
      });
    });
    if (rows.length) alerted++;
    created.push(...rows);
  }
  emitNotificationsNew(deps, created);
  return alerted;
}
