import type { Params } from '@angular/router';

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
 * Безпечний шлях повернення: лише внутрішній, не сторінка входу. Завершення профілю саме не
 * ціль — береться його `returnTo` (сесія завершилась посеред форми).
 */
export function safeReturnTo(url: unknown): string | null {
  if (typeof url !== 'string' || !isInternal(url)) return null;
  if (url === '/' || url.startsWith('/login')) return null;
  if (url === COMPLETE_PROFILE || url.startsWith(`${COMPLETE_PROFILE}?`)) {
    return safeReturnTo(new URLSearchParams(url.slice(COMPLETE_PROFILE.length)).get('returnTo'));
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
  const query = new URLSearchParams(returnToParams(returnTo)).toString();
  return query ? `${COMPLETE_PROFILE}?${query}` : COMPLETE_PROFILE;
}
