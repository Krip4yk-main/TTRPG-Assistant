import { HttpErrorResponse } from '@angular/common/http';
import { blockErrorKey } from './block-error';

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

  it('решта — за кодом', () => {
    expect(blockErrorKey(error(409, { error: { code: 'CSRF' } }))).toBe('errors.CSRF');
    expect(blockErrorKey(error(502, '<html>'))).toBe('errors.INTERNAL');
  });
});
