import { oneshotPhase } from '@nri/shared';
import type { games } from '../db/schema/index.js';

/** Гра приймає заявки: набір відкрито (чи триває з показом заповненої), ваншот ще не почався. */
export function acceptsApplications(g: typeof games.$inferSelect, now = new Date()): boolean {
  const open = g.status === 'recruiting' || (g.status === 'started' && g.showWhenFull);
  const phase = oneshotPhase(g, now);
  return open && phase !== 'started' && phase !== 'ended';
}
