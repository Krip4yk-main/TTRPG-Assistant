import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

/** Версія збірки застосунку: `APP_VERSION` (CI) або `version` з package.json бекенду. */
export function appVersion(): string {
  if (process.env.APP_VERSION) return process.env.APP_VERSION;
  try {
    return (require('../../package.json') as { version?: string }).version ?? 'unknown';
  } catch {
    return 'unknown';
  }
}
