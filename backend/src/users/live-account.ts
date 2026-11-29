import { and, eq } from 'drizzle-orm';
import type { Tx } from '../applications/applications.rules.js';
import { users } from '../db/schema/index.js';
import { AppError } from '../http/errors.js';

/**
 * Запис власних даних користувача: S-блокування його рядка на початку транзакції, неактивний →
 * 401. Запит, що летів під час видалення чи стирання, або встигає до нього, або нічого не пише.
 * Порядок блокувань — як у видаленні: `users` першим.
 */
export async function assertLiveUser(tx: Tx, userId: number): Promise<void> {
  const [u] = await tx
    .select({ status: users.status })
    .from(users)
    .where(eq(users.id, userId))
    .for('share');
  if (u?.status !== 'active') throw new AppError(401, 'UNAUTHENTICATED');
}

/** Умова для прямого `UPDATE users` власних налаштувань (0 рядків → `assertUpdated`). */
export const liveUser = (userId: number) => and(eq(users.id, userId), eq(users.status, 'active'));

export function assertUpdated(res: { affectedRows: number }): void {
  if (res.affectedRows === 0) throw new AppError(401, 'UNAUTHENTICATED');
}
