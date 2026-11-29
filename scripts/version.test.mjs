import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { VERSION_PATTERN, computeVersion, countPatch, currentVersion } from './version.mjs';

const temp = [];
after(() => temp.forEach((d) => rmSync(d, { recursive: true, force: true })));
const tempDir = () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'nri-version-')));
  temp.push(dir);
  return dir;
};

/** Тимчасовий репозиторій: `commit(файл, вміст)`, `merge(гілка)`. */
function repo() {
  const dir = tempDir();
  const git = (...args) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
      cwd: dir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  git('init', '-q', '-b', 'beta');
  let n = 0;
  const commit = (file = `f${++n}`, text = `${n} ${file}`) => {
    writeFileSync(join(dir, file), text);
    git('add', '-A');
    git('commit', '-q', '-m', file);
  };
  return {
    dir,
    git,
    commit,
    bump: (value) => commit('VERSION', `${value}\n`),
    merge: (branch) => git('merge', '-q', '--no-ff', '-m', `merge ${branch}`, branch),
    patch: (base) => countPatch(dir, base),
  };
}

describe('computeVersion', () => {
  it('до першого релізу beta і main — «-beta», локально — «-local»', () => {
    assert.equal(computeVersion({ base: '0.31', patch: 4, channel: 'beta' }), '0.31.4-beta');
    assert.equal(computeVersion({ base: '0.31', patch: 4, channel: 'main' }), '0.31.4-beta');
    assert.equal(computeVersion({ base: '0.31', patch: 4, channel: '' }), '0.31.4-local');
  });

  it('після релізу main — без позначки, beta — «-dev»', () => {
    assert.equal(computeVersion({ base: '1.0', patch: 0, channel: 'main' }), '1.0.0');
    assert.equal(computeVersion({ base: '1.0', patch: 7, channel: 'beta' }), '1.0.7-dev');
    assert.equal(computeVersion({ base: '12.3', patch: 7 }), '12.3.7-local');
  });

  it('без числа комітів — «x»; кожен результат відповідає шаблону', () => {
    assert.equal(computeVersion({ base: '0.31', patch: null, channel: 'beta' }), '0.31.x-beta');
    for (const base of ['0.31', '1.0'])
      for (const patch of [0, 12, null])
        for (const channel of ['main', 'beta', ''])
          assert.match(computeVersion({ base, patch, channel }), VERSION_PATTERN);
  });

  it('відкидає чужі base, patch і channel', () => {
    for (const base of ['1', '1.0.0', 'v1.0', '1.0\n2.0', '$(id)', '', '01.0', '0.001'])
      assert.throws(() => computeVersion({ base, patch: 0, channel: 'beta' }), base);
    for (const patch of [-1, 1.5, '3', undefined])
      assert.throws(() => computeVersion({ base: '0.31', patch, channel: 'beta' }));
    assert.throws(() => computeVersion({ base: '0.31', patch: 0, channel: 'feature' }));
  });

  it('шаблон не пропускає довільного тексту', () => {
    for (const bad of ['0.31.4-rc', '0.31', '0.31.4-beta\n', '<b>0.31.4', '0.31.4;id', '0.31.y'])
      assert.doesNotMatch(bad, VERSION_PATTERN);
  });
});

describe('countPatch', () => {
  it('коміт зі зміною VERSION — 0, кожен наступний +1; той самий коміт — те саме число', () => {
    const r = repo();
    r.commit();
    r.bump('0.31');
    assert.equal(r.patch('0.31'), 0);
    r.commit();
    r.commit();
    assert.equal(r.patch('0.31'), 2);
    assert.equal(r.patch('0.31'), 2);
    r.bump('0.32');
    assert.equal(r.patch('0.32'), 0);
  });

  it('злиття з перемотуванням і без нього число не зменшує', () => {
    const r = repo();
    r.bump('0.31');
    r.git('checkout', '-q', '-b', 'feat');
    for (let i = 0; i < 3; i++) r.commit();
    assert.equal(r.patch('0.31'), 3);
    r.git('checkout', '-q', 'beta');
    r.commit();
    assert.equal(r.patch('0.31'), 1);
    r.merge('feat');
    assert.equal(r.patch('0.31'), 5); // 1 + 3 + коміт злиття
    // Гілка, що влила beta в себе, і перемотування beta на неї (перший предок — інший).
    r.git('checkout', '-q', '-b', 'feat2', 'HEAD~1');
    r.commit();
    r.merge('beta');
    const merged = r.patch('0.31');
    r.git('checkout', '-q', 'beta');
    r.git('merge', '-q', '--ff-only', 'feat2');
    assert.equal(r.patch('0.31'), merged);
    assert.ok(merged > 5);
  });

  it('однакова зміна VERSION у двох гілках: після злиття більше, ніж було в кожній', () => {
    const r = repo();
    r.bump('0.31');
    r.git('checkout', '-q', '-b', 'feat');
    r.bump('0.32');
    r.commit();
    r.git('checkout', '-q', 'beta');
    for (let i = 0; i < 3; i++) r.commit();
    r.bump('0.32');
    r.commit();
    r.commit();
    const before = ['beta', 'feat'].map((b) => {
      r.git('checkout', '-q', b);
      return r.patch('0.32');
    });
    assert.deepEqual(before, [2, 1]);
    for (const [into, from] of [
      ['beta', 'feat'],
      ['feat', 'beta'],
    ]) {
      r.git('checkout', '-q', '-B', `try-${into}`, into);
      r.merge(from);
      assert.ok(r.patch('0.32') > 2, into);
    }
  });

  it('повернення до попереднього VERSION не повторює вже видані числа', () => {
    const r = repo();
    r.bump('0.31');
    r.commit();
    r.bump('0.32');
    r.bump('0.31');
    assert.equal(r.patch('0.31'), 3);
  });

  it('неповна історія, тека без git, чужий репозиторій, незакомічений VERSION — null', () => {
    const r = repo();
    r.bump('0.31');
    r.commit();
    r.commit();
    const shallow = tempDir();
    execFileSync(
      'git',
      ['clone', '-q', '--depth', '1', `file://${r.dir.replaceAll('\\', '/')}`, shallow],
      { stdio: 'ignore' },
    );
    assert.equal(countPatch(shallow, '0.31'), null);
    assert.equal(countPatch(tempDir(), '0.31'), null);
    const nested = join(r.dir, 'nested');
    mkdirSync(nested);
    assert.equal(countPatch(nested, '0.31'), null);
    assert.equal(r.patch('0.99'), null);
  });
});

describe('CLI', () => {
  const script = fileURLToPath(new URL('./version.mjs', import.meta.url));
  const run = (dir, env = {}) =>
    execFileSync(process.execPath, [join(dir, 'scripts', 'version.mjs')], {
      cwd: tmpdir(),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      env: { ...process.env, VERSION_CHANNEL: '', ...env },
    });
  const install = (dir) => {
    mkdirSync(join(dir, 'scripts'));
    cpSync(script, join(dir, 'scripts', 'version.mjs'));
  };

  it('друкує версію свого репозиторію; канал — з VERSION_CHANNEL', () => {
    const r = repo();
    r.bump('0.31');
    install(r.dir);
    r.commit();
    assert.equal(run(r.dir), '0.31.1-local\n');
    assert.equal(run(r.dir, { VERSION_CHANNEL: 'beta' }), '0.31.1-beta\n');
    assert.throws(() => run(r.dir, { VERSION_CHANNEL: 'x; id' }));
    assert.equal(currentVersion({ root: r.dir, channel: 'main' }), '0.31.1-beta');
  });

  it('без git (збірка Docker) — «x»', () => {
    const dir = tempDir();
    install(dir);
    writeFileSync(join(dir, 'VERSION'), '0.31\r\n');
    assert.equal(run(dir), '0.31.x-local\n');
  });
});
