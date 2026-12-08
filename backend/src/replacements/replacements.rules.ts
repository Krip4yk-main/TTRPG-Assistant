import { and, eq, gt } from 'drizzle-orm';
import type { Tx } from '../applications/applications.rules.js';
import { gameSessions, replacementCalls, replacementInvites } from '../db/schema/index.js';

/**
 * Чинне запрошення «на заміну» цієї людини в цю гру (План 74): ще без відповіді, а сесія, на
 * яку кликали, ще не почалась. `null` — немає.
 */
export async function pendingReplacementFor(
  tx: Tx,
  gameId: number,
  userId: number,
  now: Date,
): Promise<number | null> {
  const [row] = await tx
    .select({ id: replacementInvites.id })
    .from(replacementInvites)
    .innerJoin(replacementCalls, eq(replacementCalls.id, replacementInvites.callId))
    .innerJoin(gameSessions, eq(gameSessions.id, replacementCalls.sessionId))
    .where(
      and(
        eq(replacementCalls.gameId, gameId),
        eq(replacementInvites.userId, userId),
        eq(replacementInvites.status, 'pending'),
        eq(gameSessions.status, 'scheduled'),
        gt(gameSessions.startsAt, now),
      ),
    )
    .limit(1);
  return row?.id ?? null;
}

/** Заявку подано: запрошення виконано. */
export async function markReplacementApplied(tx: Tx, inviteId: number, now: Date): Promise<void> {
  await tx
    .update(replacementInvites)
    .set({ status: 'applied', decidedAt: now })
    .where(and(eq(replacementInvites.id, inviteId), eq(replacementInvites.status, 'pending')));
}
