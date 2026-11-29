import { randomInt } from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { Tx } from '../applications/applications.rules.js';
import { users } from '../db/schema/index.js';
import { AppError } from '../http/errors.js';

export const PUBLIC_ID_ALPHABET = '23456789abcdefghjkmnpqrstuvwxyz';
export const PUBLIC_ID_LENGTH = 10;
export const PUBLIC_ID_ATTEMPTS = 5;

/** Випадковий незмінний публічний ідентифікатор користувача. */
export function generatePublicId(): string {
  let out = '';
  for (let i = 0; i < PUBLIC_ID_LENGTH; i++) {
    out += PUBLIC_ID_ALPHABET[randomInt(PUBLIC_ID_ALPHABET.length)];
  }
  return out;
}

/**
 * Нік м'яко видаленого акаунта зарезервовано (`deleted_nickname`): 409 `NICKNAME_TAKEN`.
 * Викликати в тій самій транзакції ПІСЛЯ запису `nickname`: запис чекає на видалення, що ще
 * звільняє цей нік (UNIQUE), а блокувальне читання бачить уже закомічену резервацію.
 */
export async function assertNicknameNotReserved(tx: Tx, nickname: string): Promise<void> {
  const [reserved] = await tx
    .select({ id: users.id })
    .from(users)
    .where(eq(users.deletedNickname, nickname))
    .for('share');
  if (reserved) throw new AppError(409, 'NICKNAME_TAKEN');
}
