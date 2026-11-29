import { catchError, of, throwError, type Observable } from 'rxjs';
import { toApiError } from '../api/api-error';

/** Зняти блокування: 404 — уже знято деінде, бажаний стан досягнуто, тож це успіх. */
export function liftBlock(request: Observable<void>): Observable<void> {
  return request.pipe(
    catchError((err: unknown) => {
      const { status, code } = toApiError(err);
      return status === 404 && code === 'NOT_FOUND' ? of(undefined) : throwError(() => err);
    }),
  );
}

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
