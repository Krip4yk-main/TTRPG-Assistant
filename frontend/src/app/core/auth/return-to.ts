import type { Params } from '@angular/router';
import { ACCOUNT_RESTORE_PATH } from '@nri/shared';

const COMPLETE_PROFILE = '/complete-profile';

/** Як на бекенді: довший `returnTo` відкидається. */
const RETURN_TO_MAX = 2048;

const internal = (url: string): boolean => /^\/(?![/\\])\P{Cc}*$/u.test(url);

/**
 * Відносний шлях усередині сайту без керівних символів — і сам, і декодований
 * (`/%5Cevil.com`), як на бекенді.
 */
function isInternal(url: string): boolean {
  try {
    return url.length <= RETURN_TO_MAX && internal(url) && internal(decodeURIComponent(url));
  } catch {
    return false;
  }
}

/**
 * Безпечний шлях повернення: лише внутрішній, не сторінка входу. Завершення профілю й відновлення
 * акаунта самі не ціль — береться їхній `returnTo` (сесія завершилась посеред форми).
 */
export function safeReturnTo(url: unknown): string | null {
  if (typeof url !== 'string' || !isInternal(url)) return null;
  const raw = url.split(/[?#]/, 1)[0]!;
  // Роутер сам прибирає кінцеву «/», матричні параметри й кодування — порівнюємо так само.
  const path = decodeURIComponent(raw).split(';', 1)[0]!.replace(/\/+$/, '').toLowerCase();
  if (url === '/' || path.startsWith('/login')) return null;
  if (path === COMPLETE_PROFILE || path === ACCOUNT_RESTORE_PATH) {
    const query = url.slice(raw.length).split('#', 1)[0];
    return safeReturnTo(new URLSearchParams(query).get('returnTo'));
  }
  return url;
}

/** `{ returnTo }` для посилання на вхід чи завершення профілю; небезпечний або головна — без нього. */
export function returnToParams(url: unknown): Params {
  const returnTo = safeReturnTo(url);
  return returnTo ? { returnTo } : {};
}

/** Куди після входу: незавершений профіль — спершу форма, далі туди, звідки почали. */
export function completeProfileUrl(returnTo: unknown): string {
  return withReturnTo(COMPLETE_PROFILE, returnTo);
}

/** Вхід у видалений акаунт: сторінка «Відновити акаунт?», що пам'ятає, звідки почали вхід. */
export function restoreAccountUrl(returnTo: unknown): string {
  return withReturnTo(ACCOUNT_RESTORE_PATH, returnTo);
}

/** Додає до шляху `returnTo`, якщо він безпечний і не головна (як на бекенді). */
export function withReturnTo(path: string, returnTo: unknown): string {
  const query = new URLSearchParams(returnToParams(returnTo)).toString();
  return query ? `${path}?${query}` : path;
}
