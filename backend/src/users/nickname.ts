import { randomInt } from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { Tx } from '../applications/applications.rules.js';
import { isDuplicateKey } from '../db/errors.js';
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

const NICKNAME_MAX = 32;
const FALLBACK_SUFFIX = 5;
const FALLBACK_ATTEMPTS = 5;

/** Нік на основі `base` з випадковим суфіксом (правила ніка дотримано). */
function fallbackNickname(base: string): string {
  let head = '';
  for (const ch of base) {
    if (head.length + ch.length > NICKNAME_MAX - FALLBACK_SUFFIX - 1) break;
    head += ch;
  }
  return `${head}_${generatePublicId().slice(0, FALLBACK_SUFFIX)}`;
}

/**
 * Записує нік `base`, а якщо він зайнятий (попередній образ під час оновлення не знає про
 * `deleted_nickname`) — похідний від нього. `write` має бути повторюваним у межах транзакції:
 * помилка UNIQUE відкочує лише сам запит. Повертає записаний нік.
 */
export async function writeNicknameOrFallback(
  base: string,
  write: (nickname: string) => Promise<void>,
): Promise<string> {
  for (let attempt = 0; ; attempt++) {
    const nickname = attempt === 0 ? base : fallbackNickname(base);
    try {
      await write(nickname);
      return nickname;
    } catch (err) {
      const taken =
        isDuplicateKey(err) || (err instanceof AppError && err.code === 'NICKNAME_TAKEN');
      if (!taken || attempt >= FALLBACK_ATTEMPTS) throw err;
    }
  }
}
