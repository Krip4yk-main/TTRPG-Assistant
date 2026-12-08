import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  ALL,
  BACKEND,
  BOT,
  NOT_IN_PROD,
  REQUIRED,
  ROOT,
  STACK_SET,
  buildFiles,
} from './swarm-env.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = (f) => readFileSync(join(root, f), 'utf8').replaceAll('\r\n', '\n');
const dir = mkdtempSync(join(tmpdir(), 'nri-swarm-'));
after(() => rmSync(dir, { recursive: true, force: true }));

/** Вигадане значення: збирається під час тесту. */
const fake = (label) => `fake-${label}-${'x'.repeat(8)}`;
const required = () => Object.fromEntries(REQUIRED.map((n) => [n, fake(n.toLowerCase())]));
const stack = read('deploy/docker/stack.swarm.yml');

describe('swarm-env: назви', () => {
  it('кожна змінна бекенду має рівно одне джерело', () => {
    const keys = [...read('backend/src/config/env.ts').matchAll(/^ {4}([A-Z][A-Z0-9_]+):/gm)]
      .map((m) => m[1])
      .sort();
    assert.ok(keys.length > 40);
    const sources = [
      ...BACKEND,
      ...STACK_SET.filter((n) => n !== 'BACKEND_INTERNAL_URL'),
      ...NOT_IN_PROD,
    ];
    assert.deepEqual([...sources].sort(), keys);
  });

  it('змінні бота — з bot/.env або зі стека', () => {
    const keys = [...read('bot/src/config/env.ts').matchAll(/^ {2}([A-Z][A-Z0-9_]+):/gm)].map(
      (m) => m[1],
    );
    assert.ok(keys.includes('TELEGRAM_BOT_TOKEN'));
    assert.deepEqual(
      keys.filter((k) => ![...BOT, ...STACK_SET].includes(k)),
      [],
    );
  });

  it('крок робочого процесу передає рівно ці назви', () => {
    const wf = read('.github/workflows/deploy.yml');
    const step = wf.slice(wf.indexOf('The env files, encrypted for the server'));
    const block = step.slice(0, step.indexOf('run: |'));
    const names = [
      ...block.matchAll(/^ {10}([A-Z][A-Z0-9_]+): \$\{\{ secrets\.(\w+) \|\| vars\.(\w+) \}\}$/gm),
    ];
    for (const m of names) assert.ok(m[1] === m[2] && m[1] === m[3], m[1]);
    assert.deepEqual(
      names.map((m) => m[1]),
      ALL,
    );
  });

  it('кожне ${…} стека береться з кореневого .env', () => {
    const used = [
      ...new Set([...stack.matchAll(/(?<!\$)\$\{([A-Z][A-Z0-9_]*)/g)].map((m) => m[1])),
    ];
    assert.ok(used.includes('MYSQL_ROOT_PASSWORD'));
    assert.deepEqual(
      used.filter((n) => !ROOT.includes(n)),
      [],
    );
  });
});

describe('swarm-env: файли', () => {
  it('розкладає значення по файлах; порожнього й чужого немає', () => {
    const { files, missing, invalid } = buildFiles({
      ...required(),
      LOG_LEVEL: 'info',
      GOOGLE_CLIENT_ID: '',
      DEV_LOGIN_CODES: fake('dev'),
      R2_ACCOUNT_ID: 'a'.repeat(32),
    });
    assert.deepEqual(missing, []);
    assert.deepEqual(invalid, []);
    assert.deepEqual(Object.keys(files), ['.env', 'backend/.env', 'bot/.env', 'cloudflared/.env']);
    assert.match(files['.env'], /^MYSQL_ROOT_PASSWORD=fake-mysql_root_password-x+$/m);
    assert.match(files['.env'], /^R2_ACCOUNT_ID=a{32}$/m);
    assert.match(files['backend/.env'], /^R2_ACCOUNT_ID=a{32}$/m);
    assert.match(files['bot/.env'], /^LOG_LEVEL=info$/m);
    assert.match(files['backend/.env'], /^LOG_LEVEL=info$/m);
    assert.equal(files['cloudflared/.env'], `TUNNEL_TOKEN=${fake('tunnel_token')}\n`);
    for (const content of Object.values(files)) {
      assert.doesNotMatch(
        content,
        /GOOGLE_CLIENT_ID|DEV_LOGIN_CODES|MYSQL_PASSWORD=.*\n.*DATABASE_URL/,
      );
    }
    assert.doesNotMatch(files['bot/.env'], /MYSQL/);
  });

  it("обов'язкові порожні й багаторядкові — у звіті", () => {
    const env = { ...required(), TUNNEL_TOKEN: '', HEALTH_TOKEN: 'a\nb' };
    const { missing, invalid } = buildFiles(env);
    assert.deepEqual(missing, ['TUNNEL_TOKEN']);
    assert.deepEqual(invalid, ['HEALTH_TOKEN']);
    // перенос у кінці вставленого значення — не помилка, його обрізано
    assert.deepEqual(buildFiles({ ...required(), HEALTH_TOKEN: 'abc\n' }).invalid, []);
  });

  const run = (env) =>
    spawnSync(process.execPath, [join(root, 'scripts/swarm-env.mjs'), dir], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...env },
    });

  it('скрипт пише файли й друкує лише назви', () => {
    const env = { ...required(), HEALTH_TOKEN: fake('health') };
    const res = run(env);
    assert.equal(res.status, 0, res.stderr);
    for (const value of Object.values(env)) assert.ok(!(res.stdout + res.stderr).includes(value));
    assert.match(res.stdout, /backend\/\.env: .*HEALTH_TOKEN/);
    assert.ok(existsSync(join(dir, 'cloudflared/.env')));
    assert.match(readFileSync(join(dir, 'backend/.env'), 'utf8'), /^HEALTH_TOKEN=fake-health-x+$/m);
  });

  it("без обов'язкового — помилка з назвою, без значень", () => {
    const env = { ...required(), INTERNAL_API_KEY: '' };
    const res = run(env);
    assert.equal(res.status, 1);
    assert.match(res.stderr, /INTERNAL_API_KEY/);
    for (const value of Object.values(env)) if (value) assert.ok(!res.stderr.includes(value));
  });
});

describe('stack.swarm.yml: правила плейбука Кейна', () => {
  const services = [...stack.matchAll(/^ {2}([a-z][a-z-]*):$/gm)].map((m) => m[1]);
  const body = stack.slice(stack.indexOf('\nservices:'), stack.indexOf('\nnetworks:'));

  it('сервіси, яких чекає app.yml', () => {
    for (const s of [
      'mysql',
      'redis',
      'migrate',
      'backend',
      'bot',
      'frontend',
      'backup',
      'cloudflared',
    ]) {
      assert.ok(services.includes(s), s);
    }
  });

  it('без шляхів хоста, cap_add, network_mode і host-мереж', () => {
    const mounts = [...body.matchAll(/^ {6}- ([^\s:]+):\//gm)].map((m) => m[1]);
    assert.deepEqual(mounts.sort(), ['backups', 'frontend_confd', 'mysql_data', 'redis_data']);
    assert.doesNotMatch(body, /type: bind|source: \//);
    const code = stack.replace(/^\s*#.*$/gm, '');
    assert.doesNotMatch(code, /cap_add|network_mode|bprivileged:|driver: host|docker\.sock/);
  });

  it('env_file лише з теки стека й ті, що пише робочий процес', () => {
    const files = [...stack.matchAll(/env_file: (\S+)/g)].map((m) => m[1]);
    assert.deepEqual([...new Set(files)].sort(), ['backend/.env', 'bot/.env', 'cloudflared/.env']);
  });

  it('образи застосунку — ttrpg-<назва з images-prod.yaml>', () => {
    const parts = [...stack.matchAll(/image: ghcr\.io\/krip4yk-main\/ttrpg-([a-z]+)$/gm)].map(
      (m) => m[1],
    );
    assert.deepEqual([...new Set(parts)].sort(), ['backend', 'backup', 'bot', 'frontend']);
  });

  it('сторонні образи закріплені дайджестом', () => {
    const others = [...stack.matchAll(/image: (\S+)$/gm)]
      .map((m) => m[1])
      .filter((i) => !i.startsWith('ghcr.io/krip4yk-main/'));
    assert.ok(others.length >= 3);
    for (const image of others) assert.match(image, /@sha256:[0-9a-f]{64}$/, image);
  });

  // Частина файлу одного сервісу (до наступного сервісу чи кінця розділу services).
  const own = [...body.matchAll(/^ {2}([a-z][a-z-]*):$/gm)].map((m) => m[1]);
  const part = (s) => {
    const from = body.indexOf(`\n  ${s}:\n`);
    const next = own.map((o) => body.indexOf(`\n  ${o}:\n`)).filter((i) => i > from);
    return body.slice(from, next.length ? Math.min(...next) : undefined);
  };

  it('метрики: мережа ttrpg-metrics лише в бекенду й cloudflared (План 76)', () => {
    assert.match(stack, /name: ttrpg-metrics/);
    const withMetrics = own.filter((s) => /networks: \[[^\]]*\bmetrics\b/.test(part(s)));
    assert.deepEqual(withMetrics.sort(), ['backend', 'cloudflared']);
  });

  it('кожен сервіс: без capabilities, корінь лише для читання, ліміти, журнал journald', () => {
    assert.deepEqual(own, [...new Set(own)]);
    assert.equal(own.length, 8);
    for (const s of own) {
      const p = part(s);
      assert.match(p, /cap_drop: \[ALL\]/, s);
      assert.match(p, /read_only: true/, s);
      assert.match(p, /limits: \{ memory: \d+[mg], cpus: '[\d.]+', pids: 512 \}/, s);
      assert.match(p, /logging: \*logging/, s);
    }
    assert.match(stack, /driver: journald/);
  });

  it('внутрішні мережі; mysql, redis і frontend — без виходу назовні', () => {
    for (const n of ['entry', 'botnet', 'db', 'cache']) {
      assert.match(stack, new RegExp(`\\n  ${n}: \\{ internal: true \\}`), n);
    }
    assert.match(part('mysql'), /networks: \[db\]/);
    assert.match(part('redis'), /networks: \[cache\]/);
    assert.match(part('frontend'), /networks: \[entry\]/);
  });

  it('configs — лише з теки стека; користувач backup без зайвих прав', () => {
    const files = [...stack.matchAll(/^ +file: (\S+)/gm)].map((m) => m[1]);
    assert.deepEqual(files, ['./mysql-init/backup-user.sh']);
    const script = read('deploy/docker/mysql-init/backup-user.sh');
    assert.match(script, /GRANT SELECT, LOCK TABLES, SHOW VIEW, TRIGGER ON \\`nri\\`\.\*/);
    assert.doesNotMatch(
      script,
      /ON \\`nri\\`\.\* TO 'backup'@'%';\n.*ALL PRIVILEGES ON \\`nri\\`\.\*/,
    );
    assert.doesNotMatch(script, /GRANT ALL PRIVILEGES ON \*\.\*/);
  });
});
