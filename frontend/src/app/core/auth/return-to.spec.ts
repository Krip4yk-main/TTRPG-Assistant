import { completeProfileUrl, restoreAccountUrl, returnToParams, safeReturnTo } from './return-to';

describe('returnTo', () => {
  it.each([
    '//evil.com',
    '/\\evil.com',
    '/%5Cevil.com',
    '/%2Fevil.com',
    '%2F%2Fevil.com',
    'https://evil.com',
    'javascript:alert(1)',
    'evil.com',
    '/%E0%A4%A',
    '/\t/evil.com',
    '/games\n',
    '/%09/evil.com',
    '/games%0d%0aX: y',
    '/games\u007f',
    '/' + 'a'.repeat(2048),
    '',
    '/',
    '/login',
    '/login?returnTo=/games',
    null,
    undefined,
    ['/games', '/games/2'],
  ])('unsafe or useless %s → null, no query, plain complete-profile', (url) => {
    expect(safeReturnTo(url)).toBeNull();
    expect(returnToParams(url)).toEqual({});
    expect(completeProfileUrl(url)).toBe('/complete-profile');
  });

  it('internal paths are kept with their query and fragment', () => {
    expect(safeReturnTo('/games/7?action=apply#top')).toBe('/games/7?action=apply#top');
    expect(safeReturnTo('/' + 'a'.repeat(2047))).toHaveLength(2048);
    expect(returnToParams('/games/7')).toEqual({ returnTo: '/games/7' });
    expect(completeProfileUrl('/games/7?a=1&b=2')).toBe(
      '/complete-profile?returnTo=%2Fgames%2F7%3Fa%3D1%26b%3D2',
    );
  });

  it('the restore page is not a target itself either (no loop after sign-in)', () => {
    expect(safeReturnTo('/account/restore')).toBeNull();
    expect(safeReturnTo('/account/restore#x')).toBeNull();
    expect(safeReturnTo('/account/restore/')).toBeNull();
    expect(safeReturnTo('/Account/RESTORE')).toBeNull();
    expect(safeReturnTo('/account/%72estore;a=1')).toBeNull();
    expect(safeReturnTo('/LOGIN?returnTo=/games')).toBeNull();
    expect(safeReturnTo('/account/restore/?returnTo=%2Fgames%2F7')).toBe('/games/7');
    expect(safeReturnTo('/account/restore?returnTo=%2Fgames%2F7')).toBe('/games/7');
    expect(safeReturnTo('/account/restore?returnTo=%2F%2Fevil.com')).toBeNull();
    expect(safeReturnTo('/account')).toBe('/account');
    expect(restoreAccountUrl('/games/7')).toBe('/account/restore?returnTo=%2Fgames%2F7');
    expect(restoreAccountUrl('//evil.com')).toBe('/account/restore');
  });

  it('complete-profile is not a target itself: its own returnTo is used, and it must be safe too', () => {
    expect(safeReturnTo('/complete-profile')).toBeNull();
    expect(safeReturnTo('/complete-profile?returnTo=%2Fgames%2F7')).toBe('/games/7');
    expect(safeReturnTo('/complete-profile?returnTo=%2F%2Fevil.com')).toBeNull();
    expect(safeReturnTo('/complete-profile?returnTo=%2Fgames%2F7#top')).toBe('/games/7');
    expect(
      safeReturnTo(
        `/complete-profile?returnTo=${encodeURIComponent(completeProfileUrl('/games/7'))}`,
      ),
    ).toBe('/games/7');
  });
});
