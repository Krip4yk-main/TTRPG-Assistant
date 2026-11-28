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

  it('defaults: Axiom URL, log archive prefix, Cloudflare off', () => {
    const env = loadEnv(base);
    expect(env.AXIOM_URL).toBe('https://api.axiom.co');
    expect(env.LOG_ARCHIVE_PREFIX).toBe('logs');
    expect(env.CLOUDFLARE_PROXIED).toBe(false);
  });

  it('storage endpoints must be https', () => {
    expect(() => loadEnv({ ...base, BACKUP_S3_ENDPOINT: 'http://x.example' })).toThrow(
      /BACKUP_S3_ENDPOINT/,
    );
    expect(() => loadEnv({ ...base, LOG_ARCHIVE_ENDPOINT: 'ftp://x.example' })).toThrow(
      /LOG_ARCHIVE_ENDPOINT/,
    );
  });

  it('health token and storage secrets are masked in logs', () => {
    const vals = {
      HEALTH_TOKEN: 'a'.repeat(32),
      BACKUP_S3_SECRET_ACCESS_KEY: ['b', 'secret'].join('-'),
      LOG_ARCHIVE_SECRET_ACCESS_KEY: ['c', 'secret'].join('-'),
    };
    const secrets = logSecrets(loadEnv({ ...base, ...vals }));
    for (const v of Object.values(vals)) expect(secrets).toContain(v);
  });
});
