import { TestBed } from '@angular/core/testing';
import { NavigationError } from '@angular/router';
import {
  CHUNK_RELOAD_GUARD_MS,
  CHUNK_RELOAD_KEY,
  PAGE_RELOAD,
  isChunkLoadError,
  reloadOnChunkError,
} from './chunk-reload';

describe('chunk reload after a new release', () => {
  const reload = vi.fn();

  beforeEach(() => {
    reload.mockReset();
    sessionStorage.removeItem(CHUNK_RELOAD_KEY);
    TestBed.configureTestingModule({ providers: [{ provide: PAGE_RELOAD, useValue: reload }] });
  });

  const fail = (url: string, message: string) =>
    TestBed.runInInjectionContext(() =>
      reloadOnChunkError(new NavigationError(1, url, new TypeError(message))),
    );

  it('recognises chunk load errors of Chrome, Firefox and Safari only', () => {
    expect(
      isChunkLoadError(
        new TypeError('Failed to fetch dynamically imported module: https://x/chunk-AB12.js'),
      ),
    ).toBe(true);
    expect(isChunkLoadError(new TypeError('error loading dynamically imported module'))).toBe(true);
    expect(isChunkLoadError(new TypeError('Importing a module script failed.'))).toBe(true);
    expect(isChunkLoadError(new Error('NG04002: Cannot match any routes'))).toBe(false);
    expect(isChunkLoadError(null)).toBe(false);
  });

  it('reloads the target page once; the same page again only after the guard time', () => {
    fail('/games/5', 'Failed to fetch dynamically imported module: /chunk-1.js');
    expect(reload).toHaveBeenCalledWith('/games/5');
    fail('/games/5', 'Failed to fetch dynamically imported module: /chunk-1.js');
    expect(reload).toHaveBeenCalledTimes(1);
    // Інша адреса — можна.
    fail('/my-games', 'Failed to fetch dynamically imported module: /chunk-2.js');
    expect(reload).toHaveBeenCalledTimes(2);
    vi.setSystemTime(Date.now() + CHUNK_RELOAD_GUARD_MS + 1);
    fail('/games/5', 'Failed to fetch dynamically imported module: /chunk-1.js');
    expect(reload).toHaveBeenCalledTimes(3);
  });

  it('other navigation errors are left alone', () => {
    fail('/games/5', 'Something else broke');
    expect(reload).not.toHaveBeenCalled();
  });
});
