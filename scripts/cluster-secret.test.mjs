import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ALLOWED, CLUSTER_SET, LOCAL_ONLY, pickValues } from './cluster-secret.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = (f) => readFileSync(join(root, f), 'utf8').replaceAll('\r\n', '\n');
const dir = mkdtempSync(join(tmpdir(), 'nri-seal-'));
after(() => rmSync(dir, { recursive: true, force: true }));

/** Вигадане значення: збирається під час тесту. */
const fake = (label) => `fake-${label}-${'x'.repeat(8)}`;

const run = (env, file = 'secret.json') => {
  const out = join(dir, file);
  rmSync(out, { force: true });
  const res = spawnSync(process.execPath, [join(root, 'scripts/cluster-secret.mjs'), out], {
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      SECRET_NAME: 'n',
      SECRET_NAMESPACE: 'ns',
      ...env,
    },
  });
  return { ...res, log: res.stdout + res.stderr, out };
};

describe('cluster-secret: назви', () => {
  it('кожна змінна бекенду має рівно одне джерело', () => {
    const keys = [...read('backend/src/config/env.ts').matchAll(/^ {4}([A-Z][A-Z0-9_]+):/gm)]
      .map((m) => m[1])
      .sort();
    assert.ok(keys.length > 40);
    assert.deepEqual([...ALLOWED, ...CLUSTER_SET, ...LOCAL_ONLY].sort(), keys);
  });

  it('змінні бота — з тих самих джерел', () => {
    const keys = [...read('bot/src/config/env.ts').matchAll(/^ {2}([A-Z][A-Z0-9_]+):/gm)].map(
      (m) => m[1],
    );
    assert.ok(keys.includes('TELEGRAM_BOT_TOKEN'));
    const known = [...ALLOWED, ...CLUSTER_SET, 'BACKEND_INTERNAL_URL'];
    assert.deepEqual(
      keys.filter((k) => !known.includes(k)),
      [],
    );
  });
});

describe('cluster-secret: відбір', () => {
  it('лише відомі назви; чуже й кластерне не йде', () => {
    const values = pickValues({
      HEALTH_TOKEN: fake('secret'),
      LOG_LEVEL: 'debug',
      TEST_SECRET: fake('test'),
      NODE_OPTIONS: fake('opt'),
      DATABASE_URL: fake('db'),
    });
    assert.deepEqual(values, { HEALTH_TOKEN: fake('secret'), LOG_LEVEL: 'debug' });
  });

  it('переноси в кінці прибираються, усередині лишаються, порожнє пропускається', () => {
    const values = pickValues({
      TELEGRAM_BOT_TOKEN: `${fake('t')}\r\n\n`,
      HEALTH_TOKEN: 'a\nb',
      GOOGLE_CLIENT_SECRET: '\n',
      GOOGLE_CLIENT_ID: '',
    });
    assert.deepEqual(values, { TELEGRAM_BOT_TOKEN: fake('t'), HEALTH_TOKEN: 'a\nb' });
  });
});

describe('cluster-secret: запуск', () => {
  it('пише Secret, а в журнал — лише назви', () => {
    const r = run({ TELEGRAM_BOT_TOKEN: fake('tok'), LOG_LEVEL: 'warn', TEST_SECRET: fake('x') });
    assert.equal(r.status, 0);
    assert.deepEqual(JSON.parse(readFileSync(r.out, 'utf8')), {
      apiVersion: 'v1',
      kind: 'Secret',
      type: 'Opaque',
      metadata: { name: 'n', namespace: 'ns' },
      stringData: { LOG_LEVEL: 'warn', TELEGRAM_BOT_TOKEN: fake('tok') },
    });
    assert.match(r.log, /sealing 2 values/);
    for (const v of [fake('tok'), fake('x'), 'warn']) assert.ok(!r.log.includes(v));
  });

  it('немає що надсилати — помилка без файлу', () => {
    const r = run({ TEST_SECRET: fake('x'), HEALTH_TOKEN: '' });
    assert.equal(r.status, 1);
    assert.equal(existsSync(r.out), false);
  });
});

describe('secrets.yml', () => {
  const yml = read('.github/workflows/secrets.yml');

  it('лише beta, середовище, файл і печатка — як домовлено з кластером', () => {
    assert.match(yml, /if: github\.ref == 'refs\/heads\/beta'/);
    assert.match(yml, /environment: Test-Environment\n/);
    assert.match(yml, /SECRET_NAME: ttrpg-external\n/);
    assert.match(yml, /SECRET_NAMESPACE: ttrpg\n/);
    assert.match(yml, /SEALED_FILE: deploy\/secrets\/ttrpg-external\.yaml\n/);
    assert.ok(!/pull_request/.test(yml));
  });

  it('кожна назва — поіменно й лише в кроці збирання; «усі секрети» не читаються', () => {
    const listed = [
      ...yml.matchAll(/^ {10}([A-Z0-9_]+): \$\{\{ secrets\.(\w+) \|\| vars\.(\w+) \}\}$/gm),
    ];
    assert.deepEqual(
      listed.map((m) => m[1]),
      ALLOWED,
    );
    for (const [, name, secret, variable] of listed)
      assert.deepEqual([secret, variable], [name, name]);
    assert.equal(yml.match(/\$\{\{[^}]*\bsecrets\b/g).length, ALLOWED.length);
    assert.ok(!/toJSON|set -x|-o xtrace|secrets: inherit/.test(yml));
  });
});
