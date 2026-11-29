import { createRequire } from 'node:module';
import { isAppVersion } from '@nri/shared';

const require = createRequire(import.meta.url);

let fallback: string | undefined;

/**
 * Версія збірки бекенду: `APP_VERSION` (CI вшиває в образ); без неї чи з чужим значенням — файл
 * `VERSION` і git (`0.31.4-local`; в образі без git — `0.31.x-local`), див. scripts/version.mjs.
 */
export function appVersion(env: NodeJS.ProcessEnv = process.env): string {
  if (isAppVersion(env.APP_VERSION)) return env.APP_VERSION;
  return (fallback ??= localVersion());
}

function localVersion(): string {
  try {
    const { currentVersion } = require('../../../scripts/version.mjs') as {
      currentVersion(opts: { channel: string }): string;
    };
    return currentVersion({ channel: '' });
  } catch {
    return 'unknown';
  }
}
