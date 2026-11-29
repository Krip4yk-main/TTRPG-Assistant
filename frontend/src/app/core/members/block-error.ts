import { toApiError } from '../api/api-error';

/**
 * Текст помилки дій блокування (ключ i18n): без зв'язку — про з'єднання; 404 — уже змінено деінде
 * або сервер старої версії ще не знає цього шляху (відповіді однакові); решта — за кодом.
 */
export function blockErrorKey(err: unknown): string {
  const { status, code } = toApiError(err);
  if (status === 0) return 'shell.connectionError';
  if (status === 404) return 'members.blocking.notFound';
  return `errors.${code}`;
}
