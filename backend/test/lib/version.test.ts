import { isAppVersion } from '@nri/shared';
import { describe, expect, it } from 'vitest';
import { appVersion } from '../../src/lib/version.js';

describe('appVersion', () => {
  it('APP_VERSION зі збірки', () => {
    expect(appVersion({ APP_VERSION: '0.31.4-beta' })).toBe('0.31.4-beta');
    expect(appVersion({ APP_VERSION: '1.0.4' })).toBe('1.0.4');
  });

  it.each(['', 'latest', '0.31.4-beta; id'])(
    'APP_VERSION = %j — VERSION і git, «-local», а не package.json',
    (APP_VERSION) => {
      const v = appVersion({ APP_VERSION });
      expect(isAppVersion(v)).toBe(true);
      expect(v).toMatch(/-local$/);
      expect(v).not.toMatch(/^0\.1\.0/);
    },
  );
});
