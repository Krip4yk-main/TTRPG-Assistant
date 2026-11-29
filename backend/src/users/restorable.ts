import type { users } from '../db/schema/index.js';

type Row = Pick<typeof users.$inferSelect, 'status' | 'birthDate' | 'deletedNickname'>;

/**
 * Акаунт видалено так, що його можна відновити (План 31). Стирання (зокрема за старим правилом)
 * прибирає і дату народження, і `deleted_nickname`. Сам лише `deleted_nickname` не показовий: він
 * NULL і в м'яко видаленого, чий нік уже тримав інший видалений акаунт.
 */
export const isRestorable = (u: Row): boolean =>
  u.status === 'deleted' && (u.birthDate !== null || u.deletedNickname !== null);

/** Остаточно недоступний: стерто без можливості відновлення. */
export const isErased = (u: Row): boolean => u.status === 'deleted' && !isRestorable(u);
