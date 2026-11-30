import { and, eq, isNull } from 'drizzle-orm';
import type { BanDataAction, BanDataDto } from '@nri/shared';
import type { AppDeps } from '../app.js';
import type { Tx } from '../applications/applications.rules.js';
import type { Db } from '../db/client.js';
import { sanctions, users } from '../db/schema/index.js';
import { AppError } from '../http/errors.js';
import { activeBans } from '../moderation/ban-wipe.bans.js';
import { wipePlan } from '../moderation/ban-wipe.rules.js';
import { isErased } from '../users/restorable.js';
import { removeBannedAccount } from '../users/users.service.js';
import type { BanDataGrant } from './ban-data-grant.js';

type UserRow = typeof users.$inferSelect;

/** Дозвіл уже не про цей бан (знято, новий період, стерто) → 404. */
function assertGrant(u: UserRow | undefined, grant: BanDataGrant): asserts u is UserRow {
  if (!u || !u.isBanned || u.banEpoch !== grant.banEpoch || isErased(u)) {
    throw new AppError(404, 'NOT_FOUND');
  }
}

/**
 * Стан бану й дозволені дії. Постійний (зокрема лише прапорцем) — тільки стерти: дані й так буде
 * стерто. Уже видалений — теж лише стерти.
 */
async function stateOf(q: Db | Tx, u: UserRow, now: Date): Promise<BanDataDto> {
  const bans = await activeBans(q, u.id, now);
  // Строк щойно минув, а задача ще не зняла бан: це не «лише прапорець».
  const unlifted = await q
    .select({ endsAt: sanctions.endsAt })
    .from(sanctions)
    .where(
      and(eq(sanctions.userId, u.id), eq(sanctions.type, 'global_ban'), isNull(sanctions.liftedAt)),
    );
  const permanent = unlifted.length === 0 || unlifted.some((s) => s.endsAt === null);
  const { at, paused } = wipePlan(u.role, bans);
  let actions: BanDataAction[] = ['delete', 'erase'];
  if (permanent || u.status === 'deleted') actions = ['erase'];
  if (u.role === 'owner') actions = [];
  return {
    permanent,
    endsAt: permanent
      ? null
      : new Date(Math.max(...unlifted.map((s) => s.endsAt!.getTime()))).toISOString(),
    wipeAt: at?.toISOString() ?? null,
    wipePaused: paused,
    actions,
  };
}

/** Дані екрана бану. */
export async function banData(
  { db }: Pick<AppDeps, 'db'>,
  grant: BanDataGrant,
): Promise<BanDataDto> {
  const [u] = await db.select().from(users).where(eq(users.id, grant.userId));
  assertGrant(u, grant);
  return stateOf(db, u, new Date());
}

/** Видалення чи стирання забаненим (бан лишається); недозволена дія → 403, дозвіл не гасне. */
export async function removeBannedData(
  deps: AppDeps,
  grant: BanDataGrant,
  consume: () => Promise<boolean>,
  action: BanDataAction,
): Promise<void> {
  await removeBannedAccount(deps, action === 'erase' ? 'erase' : 'soft', {
    userId: grant.userId,
    consume,
    guard: async (tx, u) => {
      assertGrant(u, grant);
      const { actions } = await stateOf(tx, u, new Date());
      if (!actions.includes(action)) throw new AppError(403, 'FORBIDDEN');
    },
  });
}
