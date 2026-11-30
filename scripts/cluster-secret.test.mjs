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
    env: { ...process.env, SECRET_NAME: 'n', SECRET_NAMESPACE: 'ns', ...env },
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
  it('секрет перемагає змінну; чуже, кластерне й токен GitHub не йдуть', () => {
    const { values, skipped } = pickValues(
      {
        HEALTH_TOKEN: fake('secret'),
        github_token: fake('gh'),
        TEST_SECRET: fake('test'),
        NODE_OPTIONS: fake('opt'),
      },
      { HEALTH_TOKEN: fake('var'), LOG_LEVEL: 'debug', DATABASE_URL: fake('db') },
    );
    assert.deepEqual(values, { HEALTH_TOKEN: fake('secret'), LOG_LEVEL: 'debug' });
    assert.deepEqual(skipped, ['DATABASE_URL', 'NODE_OPTIONS', 'TEST_SECRET']);
  });

  it('переноси в кінці прибираються, усередині лишаються, порожнє пропускається', () => {
    const { values, skipped } = pickValues(
      {
        TELEGRAM_BOT_TOKEN: `${fake('t')}\r\n\n`,
        HEALTH_TOKEN: 'a\nb',
        GOOGLE_CLIENT_SECRET: '\n',
      },
      {},
    );
    assert.deepEqual(values, { TELEGRAM_BOT_TOKEN: fake('t'), HEALTH_TOKEN: 'a\nb' });
    assert.deepEqual(skipped, ['GOOGLE_CLIENT_SECRET']);
  });
});

describe('cluster-secret: запуск', () => {
  it('пише Secret, а в журнал — лише назви', () => {
    const values = { TELEGRAM_BOT_TOKEN: fake('tok'), TEST_SECRET: fake('other') };
    const r = run({ SECRETS_JSON: JSON.stringify(values), VARS_JSON: '{"LOG_LEVEL":"warn"}' });
    assert.equal(r.status, 0);
    assert.deepEqual(JSON.parse(readFileSync(r.out, 'utf8')), {
      apiVersion: 'v1',
      kind: 'Secret',
      type: 'Opaque',
      metadata: { name: 'n', namespace: 'ns' },
      stringData: { LOG_LEVEL: 'warn', TELEGRAM_BOT_TOKEN: fake('tok') },
    });
    assert.match(r.log, /sealing 2 values/);
    assert.match(r.log, /::warning::TEST_SECRET/);
    for (const v of [...Object.values(values), 'warn\n']) assert.ok(!r.log.includes(v));
  });

  it('немає що надсилати — помилка без файлу', () => {
    const r = run({ SECRETS_JSON: `{"TEST_SECRET":"${fake('x')}"}`, VARS_JSON: '' });
    assert.equal(r.status, 1);
    assert.equal(existsSync(r.out), false);
  });

  it('зламаний JSON — помилка без вмісту', () => {
    const r = run({ SECRETS_JSON: `{"HEALTH_TOKEN": ${fake('leak')}`, VARS_JSON: '{}' });
    assert.equal(r.status, 1);
    assert.equal(existsSync(r.out), false);
    assert.ok(!r.log.includes('leak'));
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

  it('значення доступні лише кроку збирання', () => {
    assert.equal(yml.match(/toJSON\(secrets\)/g).length, 1);
    assert.ok(!/set -x|-o xtrace|\becho[^\n]*(SECRETS|VARS)_JSON/.test(yml));
  });
});
