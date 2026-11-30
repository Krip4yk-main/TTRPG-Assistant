import { and, eq } from 'drizzle-orm';
import type { Tx } from '../applications/applications.rules.js';
import type { Db } from '../db/client.js';
import { sanctionAppeals, sanctions, users } from '../db/schema/index.js';
import type { BanRow } from './ban-wipe.rules.js';
import { activeAt } from './sanctions.enforce.js';

/** Чинні бани людини (звичайне читання). */
export async function activeBans(q: Db | Tx, userId: number, now: Date): Promise<BanRow[]> {
  const rows = await q
    .select({
      startsAt: sanctions.startsAt,
      endsAt: sanctions.endsAt,
      wipeNotifiedAt: sanctions.wipeNotifiedAt,
      wipeBanEpoch: sanctions.wipeBanEpoch,
      banEpoch: users.banEpoch,
      appealStatus: sanctionAppeals.status,
      appealDecidedAt: sanctionAppeals.decidedAt,
    })
    .from(sanctions)
    .innerJoin(users, eq(users.id, sanctions.userId))
    .leftJoin(sanctionAppeals, eq(sanctionAppeals.sanctionId, sanctions.id))
    .where(and(eq(sanctions.userId, userId), eq(sanctions.type, 'global_ban'), activeAt(now)));
  // Попередження з іншого періоду бану не рахується.
  return rows.map(({ wipeBanEpoch, banEpoch, ...b }) => ({
    ...b,
    wipeNotifiedAt: wipeBanEpoch === banEpoch ? b.wipeNotifiedAt : null,
  }));
}
