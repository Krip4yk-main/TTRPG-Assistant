import { and, eq, exists, inArray, isNotNull, or, sql } from 'drizzle-orm';
import type { Tx } from '../applications/applications.rules.js';
import type { Db } from '../db/client.js';
import { games, users } from '../db/schema/index.js';

/** Є що прибирати: адреса чи канали зв'язку (їх бачать лише учасники). */
const HAS_CONTACTS = or(isNotNull(games.address), sql`JSON_LENGTH(${games.channelLinks}) > 0`);
/** `updated_at` лишається: для інших гра не «оновлена». */
const NO_CONTACTS = { address: null, channelLinks: [], updatedAt: sql`${games.updatedAt}` };
const BATCH = 500;

/** Свої ігри майстра з адресою чи каналами — для блокування до рядка користувача. */
export async function gamesWithContacts(db: Db, userId: number): Promise<number[]> {
  const rows = await db
    .select({ id: games.id })
    .from(games)
    .where(and(eq(games.gmUserId, userId), HAS_CONTACTS));
  return rows.map((r) => r.id);
}

/** Прибирає адреси й канали зв'язку з усіх ігор майстра (його акаунт видаляється). */
export async function clearGameContacts(tx: Tx, userId: number): Promise<void> {
  await tx
    .update(games)
    .set(NO_CONTACTS)
    .where(and(eq(games.gmUserId, userId), HAS_CONTACTS));
}

/**
 * Те саме для майстрів, видалених раніше (до Плану 38 чи попереднім образом під час оновлення).
 * Повертає кількість ігор.
 */
export async function clearDeletedGmContacts(db: Db): Promise<number> {
  let total = 0;
  for (;;) {
    const ids = (
      await db
        .select({ id: games.id })
        .from(games)
        .innerJoin(users, eq(users.id, games.gmUserId))
        .where(and(eq(users.status, 'deleted'), HAS_CONTACTS))
        .limit(BATCH)
    ).map((r) => r.id);
    if (ids.length === 0) return total;
    const gmDeleted = db
      .select({ x: sql`1` })
      .from(users)
      .where(and(eq(users.id, games.gmUserId), eq(users.status, 'deleted')));
    // Доки читали, майстер міг відновитись і вписати нове.
    const [res] = await db
      .update(games)
      .set(NO_CONTACTS)
      .where(and(inArray(games.id, ids), HAS_CONTACTS, exists(gmDeleted)));
    total += res.affectedRows;
    if (ids.length < BATCH || res.affectedRows === 0) return total;
  }
}
