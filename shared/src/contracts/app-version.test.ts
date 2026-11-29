import { describe, expect, it } from 'vitest';
import { isAppVersion } from './app-version.js';

describe('isAppVersion', () => {
  it.each(['0.31.0-beta', '0.31.x-local', '1.0.4', '1.0.4-dev', '1.0.x'])('%s', (v) => {
    expect(isAppVersion(v)).toBe(true);
  });

  it.each([
    '',
    '0.31',
    'v0.31.4',
    '0.31.4-rc',
    '0.31.4-beta\n',
    '<b>0.31.4',
    `0.31.${'1'.repeat(40)}`,
    null,
    undefined,
    31,
  ])('не версія: %j', (v) => {
    expect(isAppVersion(v)).toBe(false);
  });
});
