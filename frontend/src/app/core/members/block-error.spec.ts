import { HttpErrorResponse } from '@angular/common/http';
import { BLOCKLIST_MAX } from '@nri/shared';
import { firstValueFrom, of, throwError } from 'rxjs';
import uk from '../../../assets/i18n/uk.json';
import { blockErrorKey, liftBlock } from './block-error';

describe('blockErrorKey', () => {
  const error = (status: number, body: unknown = null) =>
    new HttpErrorResponse({ status, error: body });

  it('без зв’язку — про з’єднання', () => {
    expect(blockErrorKey(error(0))).toBe('shell.connectionError');
  });

  it('404: уже змінено деінде чи сервер старої версії — окремий текст', () => {
    expect(blockErrorKey(error(404, { error: { code: 'NOT_FOUND' } }))).toBe(
      'members.blocking.notFound',
    );
    expect(blockErrorKey(error(404, 'Not Found'))).toBe('members.blocking.notFound');
  });

  it('повний список — свій текст', () => {
    const key = blockErrorKey(error(409, { error: { code: 'BLOCKLIST_FULL' } }));
    expect(key).toBe('errors.BLOCKLIST_FULL');
    expect(uk.errors.BLOCKLIST_FULL).toContain(`${BLOCKLIST_MAX}`);
  });

  it('зняття: уже знято (404) — успіх, інше — помилка', async () => {
    await expect(firstValueFrom(liftBlock(of(undefined)))).resolves.toBeUndefined();
    const gone = error(404, { error: { code: 'NOT_FOUND' } });
    await expect(firstValueFrom(liftBlock(throwError(() => gone)))).resolves.toBeUndefined();
    for (const err of [error(404, '<html>'), error(0), error(403)]) {
      await expect(firstValueFrom(liftBlock(throwError(() => err)))).rejects.toBe(err);
    }
  });

  it('решта — за кодом', () => {
    expect(blockErrorKey(error(409, { error: { code: 'CSRF' } }))).toBe('errors.CSRF');
    expect(blockErrorKey(error(502, '<html>'))).toBe('errors.INTERNAL');
  });
});
