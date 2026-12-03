import { describe, expect, it } from 'vitest';
import { loadEnv, logSecrets } from '../../src/config/env.js';
import { TEST_PEPPER } from '../helpers.js';

const base = {
  DATABASE_URL: 'a',
  REDIS_URL: 'b',
  IDENTITY_PEPPER: TEST_PEPPER,
  INTERNAL_API_KEY: 'test-internal-key-0123456789abcdefghij',
};

describe('health env (План 25)', () => {
  it('HEALTH_TOKEN is optional (empty = not set) and at least 32 characters', () => {
    expect(loadEnv(base).HEALTH_TOKEN).toBeUndefined();
    expect(loadEnv({ ...base, HEALTH_TOKEN: '' }).HEALTH_TOKEN).toBeUndefined();
    const token = 'h'.repeat(16) + 'k'.repeat(16);
    expect(loadEnv({ ...base, HEALTH_TOKEN: token }).HEALTH_TOKEN).toBe(token);
    expect(() => loadEnv({ ...base, HEALTH_TOKEN: 'short' })).toThrow(/HEALTH_TOKEN/);
  });

  it('defaults: log archive prefix in R2, Cloudflare off', () => {
    const env = loadEnv(base);
    expect(env.R2_LOGS_PREFIX).toBe('logs');
    expect(env.CLOUDFLARE_PROXIED).toBe(false);
  });

  it('R2 account ID: 32 hex characters (empty = not set), not an address', () => {
    expect(loadEnv({ ...base, R2_ACCOUNT_ID: '' }).R2_ACCOUNT_ID).toBeUndefined();
    const id = '0f'.repeat(16);
    expect(loadEnv({ ...base, R2_ACCOUNT_ID: id }).R2_ACCOUNT_ID).toBe(id);
    for (const bad of ['https://x.r2.cloudflarestorage.com', 'abc', 'g'.repeat(32)]) {
      expect(() => loadEnv({ ...base, R2_ACCOUNT_ID: bad })).toThrow(/R2_ACCOUNT_ID/);
    }
  });

  it('health token and storage secrets are masked in logs', () => {
    const vals = {
      HEALTH_TOKEN: 'a'.repeat(32),
      R2_READ_SECRET_ACCESS_KEY: ['b', 'secret'].join('-'),
    };
    const secrets = logSecrets(loadEnv({ ...base, ...vals }));
    for (const v of Object.values(vals)) expect(secrets).toContain(v);
  });
});
