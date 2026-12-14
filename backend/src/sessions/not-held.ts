import { NOT_HELD_WINDOW_MS } from '@nri/shared';
import type { gameSessions } from '../db/schema/index.js';

type Row = Pick<typeof gameSessions.$inferSelect, 'status' | 'autoDone' | 'doneAt'>;

/** До якого часу майстер може сказати «Не відбулася»; `null` — сесія не з автоматики чи вже пізно. */
export function notHeldUntil(s: Row, now: Date = new Date()): Date | null {
  if (s.status !== 'done' || !s.autoDone || s.doneAt === null) return null;
  const until = new Date(s.doneAt.getTime() + NOT_HELD_WINDOW_MS);
  return until > now ? until : null;
}
