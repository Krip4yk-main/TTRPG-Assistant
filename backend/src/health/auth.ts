import { createHash, timingSafeEqual } from 'node:crypto';

/** Токен із заголовка `Authorization: Bearer <токен>`; інша схема чи порожньо — `null`. */
export function bearerToken(header: string | undefined | null): string | null {
  const m = /^Bearer[ ]+(\S+)\s*$/i.exec(header ?? '');
  return m?.[1] ?? null;
}

/**
 * Порівняння `HEALTH_TOKEN` за сталий час (sha256 вирівнює довжини — довжина секрету не витікає).
 * Відсутній токен ніколи не збігається.
 */
export function healthTokenMatches(given: string | null | undefined, expected: string): boolean {
  const a = createHash('sha256')
    .update(given ?? '')
    .digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b) && typeof given === 'string' && given.length > 0;
}

/**
 * Ліміт невдалих спроб авторизації (HTTP 401 і відмови WebSocket-handshake): ≤ 30 за 15 хв з
 * однієї адреси. Успішні не рахуються — моніторинг із правильним токеном ліміт не вичерпує.
 */
export const HEALTH_AUTH_FAIL_MAX = 30;
export const HEALTH_AUTH_FAIL_WINDOW_SEC = 15 * 60;
