import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

// Копія потрібних файлів: справжній runtime-config.ts (його читає dev-сервер) не чіпаємо.
const root = fileURLToPath(new URL('../', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'nri-config-'));
after(() => rmSync(dir, { recursive: true, force: true }));
for (const d of ['scripts', 'frontend/scripts']) mkdirSync(join(dir, d), { recursive: true });
for (const f of [
  'VERSION',
  'scripts/version.mjs',
  'frontend/package.json',
  'frontend/scripts/gen-runtime-config.mjs',
])
  cpSync(join(root, f), join(dir, f));

const generate = (version) => {
  execFileSync(process.execPath, [join(dir, 'frontend/scripts/gen-runtime-config.mjs')], {
    stdio: 'ignore',
    env: { ...process.env, NG_APP_VERSION: version },
  });
  const out = readFileSync(join(dir, 'frontend/src/environments/runtime-config.ts'), 'utf8');
  return /"version": "([^"]*)"/.exec(out)?.[1];
};

describe('gen-runtime-config: version', () => {
  it('NG_APP_VERSION зі збірки', () => {
    assert.equal(generate('0.31.4-beta'), '0.31.4-beta');
    assert.equal(generate('1.0.4'), '1.0.4');
  });

  it('порожня — запасна з VERSION', () => {
    assert.match(generate(''), /^\d+\.\d+\.x-local$/);
  });

  it('чуже значення зупиняє збірку', () => {
    for (const bad of [
      'latest',
      '0.31.4-beta"}; alert(1)',
      '<script>',
      '0.31.4\n',
      '1.1.'.padEnd(40, '1'),
    ])
      assert.throws(() => generate(bad), bad);
  });
});
