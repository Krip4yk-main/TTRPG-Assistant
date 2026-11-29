/** Лише відносний шлях усередині сайту: `/x`, але не `//host` і не `/\\host`. */
export const safeReturnTo = (v: unknown): string => {
  if (typeof v !== 'string') return '/';
  const ok = (x: string) => /^\/(?![/\\])/.test(x);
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
