/** Довший `returnTo` — не адреса сторінки сайту (і не місце йому в редиректі та Redis). */
const RETURN_TO_MAX = 2048;

/**
 * Лише відносний шлях усередині сайту: `/x`, але не `//host` і не `/\\host`; без керівних
 * символів (браузер викидає з адреси TAB і переведення рядка) і не довший за `RETURN_TO_MAX`.
 */
export const safeReturnTo = (v: unknown): string => {
  if (typeof v !== 'string' || v.length > RETURN_TO_MAX) return '/';
  const ok = (x: string) => /^\/(?![/\\])\P{Cc}*$/u.test(x);
  if (!ok(v)) return '/';
  // Подвійне кодування (`/%5Cevil.com`): перевіряємо й декодований вигляд.
  try {
    if (!ok(decodeURIComponent(v))) return '/';
  } catch {
    return '/';
  }
  return v;
};

/**
 * Додає до шляху `returnTo` (лише безпечний; головна — без параметра): сторінка входу й
 * завершення профілю ведуть туди, звідки людина почала вхід.
 */
export function withReturnTo(path: string, returnTo: unknown): string {
  const safe = safeReturnTo(returnTo);
  if (safe === '/') return path;
  return `${path}${path.includes('?') ? '&' : '?'}returnTo=${encodeURIComponent(safe)}`;
}
