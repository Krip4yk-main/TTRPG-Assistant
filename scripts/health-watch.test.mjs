import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  applyEvent,
  attachSocketHandlers,
  changesFromEvent,
  colorEnabled,
  diffSnapshots,
  formatChangeLine,
  formatOverallLine,
  formatQuietLine,
  parseSnapshot,
  renderTable,
} from './health-watch-lib.mjs';

const SCRIPT = fileURLToPath(new URL('./health-watch.mjs', import.meta.url));
const svc = (id, status, extra = {}) => ({
  id,
  kind: 'external',
  required: false,
  status,
  latencyMs: 12,
  checkedAt: null,
  message: null,
  ...extra,
});
const raw = (status, services) => ({
  schemaVersion: 1,
  status,
  checkedAt: '2026-11-28T10:00:00.000Z',
  services,
});
const snap = (status, services) => parseSnapshot(raw(status, services));
// Фейковий токен будується під час виконання, не літералом.
const FAKE_TOKEN = ['fake', 'tok', String(Date.now()), 'x'].join('-');

test('без змін - жодних рядків', () => {
  const a = snap('ok', [svc('mysql', 'ok'), svc('discord_api', 'ok')]);
  const b = snap('ok', [svc('mysql', 'ok', { latencyMs: 99 }), svc('discord_api', 'ok')]);
  assert.deepEqual(diffSnapshots(a, b), { changes: [], overall: null });
});

test('змінився один сервіс, статус провайдера у рядку', () => {
  const a = snap('ok', [svc('mysql', 'ok'), svc('discord_api', 'ok')]);
  const provider = { status: 'major_outage', url: 'https://x.test', checkedAt: null };
  const b = snap('ok', [
    svc('mysql', 'ok'),
    svc('discord_api', 'down', { message: 'timeout', provider }),
  ]);
  const d = diffSnapshots(a, b);
  assert.equal(d.changes.length, 1);
  assert.equal(
    formatChangeLine(d.changes[0], { time: '12:34:56' }),
    '12:34:56  discord_api  ok → down  (timeout; provider: major_outage)',
  );
});

test('зміна загального статусу', () => {
  const d = diffSnapshots(snap('ok', [svc('a', 'ok')]), snap('degraded', [svc('a', 'ok')]));
  assert.deepEqual(d.overall, { from: 'ok', to: 'degraded' });
  assert.equal(
    formatOverallLine(d.overall, { time: '01:02:03' }),
    '01:02:03  ЗАГАЛЬНИЙ СТАТУС  ok → degraded',
  );
});

test('новий і видалений сервіс', () => {
  const a = snap('ok', [svc('a', 'ok'), svc('b', 'ok')]);
  const b = snap('ok', [svc('a', 'ok'), svc('c', 'stale')]);
  const d = diffSnapshots(a, b);
  assert.deepEqual(
    d.changes.map((c) => [c.id, c.from, c.to]),
    [
      ['c', null, 'stale'],
      ['b', 'ok', null],
    ],
  );
  assert.equal(formatChangeLine(d.changes[0], { time: 't' }), 't  c  новий → stale');
  assert.equal(formatChangeLine(d.changes[1], { time: 't' }), 't  b  ok → зник');
});

test('кольори: лише для TTY і без NO_COLOR', () => {
  assert.equal(colorEnabled({ isTTY: false }, {}), false);
  assert.equal(colorEnabled({ isTTY: true }, { NO_COLOR: '1' }), false);
  assert.equal(colorEnabled({ isTTY: true }, {}), true);
  const c = { id: 'a', from: 'ok', to: 'down', message: null, providerStatus: null };
  assert.doesNotMatch(formatChangeLine(c, { time: 't', color: false }), /\u001b/);
  assert.match(formatChangeLine(c, { time: 't', color: true }), /\u001b\[31mdown/);
  assert.match(formatChangeLine(c, { time: 't', color: true }), /\u001b\[32mok/);
  assert.doesNotMatch(renderTable(snap('ok', [svc('a', 'ok')])).join('\n'), /\u001b/);
});

test('таблиця містить усі сервіси, загальний статус і час', () => {
  const s = snap('degraded', [
    svc('mysql', 'ok', { kind: 'internal' }),
    svc('discord_api', 'down', { message: 'timeout' }),
  ]);
  const t = renderTable(s).join('\n');
  for (const part of [
    'mysql',
    'внутрішній',
    'discord_api',
    'сторонній',
    'down',
    'timeout',
    'Загальний статус: degraded',
    '2026-11-28T10:00:00.000Z',
  ]) {
    assert.ok(t.includes(part), part);
  }
});

test('подія health.changed і застосування до знімка', () => {
  const provider = { status: 'operational', url: 'https://x.test', checkedAt: null };
  const s = snap('ok', [svc('a', 'ok'), svc('b', 'ok', { provider })]);
  const ev = {
    status: 'degraded',
    previousStatus: 'ok',
    checkedAt: '2026-11-28T11:00:00.000Z',
    changes: [
      { id: 'b', kind: 'external', from: 'ok', to: 'down', message: 'refused', startup: true },
    ],
  };
  const d = changesFromEvent(ev);
  assert.equal(formatChangeLine(d.changes[0], { time: 't' }), 't  b  ok → down  (старт; refused)');
  assert.deepEqual(d.overall, { from: 'ok', to: 'degraded' });
  const next = applyEvent(s, ev);
  assert.equal(next.status, 'degraded');
  assert.equal(next.services.find((x) => x.id === 'b').status, 'down');
  assert.equal(formatQuietLine(next, { time: 't' }), 't  стан без змін, 1 сервісів ok');
});

test('статус провайдера в рядку зміни друкується один раз', () => {
  const msg = 'timeout; provider reports major_outage';
  const line = formatChangeLine(
    { id: 'discord_api', from: 'ok', to: 'down', message: msg, providerStatus: 'major_outage' },
    { time: 't' },
  );
  assert.equal(line, 't  discord_api  ok → down  (timeout; provider: major_outage)');
  const fromMessage = formatChangeLine(
    { id: 'discord_api', from: 'ok', to: 'down', message: msg, providerStatus: null },
    { time: 't' },
  );
  assert.equal(fromMessage, line);
});

test('WebSocket: застарілий статус провайдера зі знімка в рядку зміни не показується', () => {
  const provider = { status: 'major_outage', url: 'https://x.test', checkedAt: null };
  const s = snap('ok', [svc('b', 'ok', { provider })]);
  const quiet = changesFromEvent(
    { status: 'ok', previousStatus: 'ok', changes: [{ id: 'b', from: 'down', to: 'ok' }] },
    s,
  );
  assert.equal(formatChangeLine(quiet.changes[0], { time: 't' }), 't  b  down → ok');
  const withProvider = changesFromEvent(
    {
      status: 'degraded',
      previousStatus: 'ok',
      changes: [{ id: 'b', from: 'ok', to: 'down', provider: { status: 'partial_outage' } }],
    },
    s,
  );
  assert.equal(
    formatChangeLine(withProvider.changes[0], { time: 't' }),
    't  b  ok → down  (provider: partial_outage)',
  );
});

async function runScript(args, env = {}) {
  const child = spawn(process.execPath, [SCRIPT, ...args], {
    env: { ...process.env, HEALTH_URL: '', HEALTH_TOKEN: FAKE_TOKEN, ...env },
  });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (out += d));
  const code = await new Promise((resolve) => child.on('close', resolve));
  return { code, out };
}

const hasLocalEnvs = existsSync(new URL('./health-watch.envs.json', import.meta.url));

test('скрипт: --env без назви - повідомлення й код != 0', async () => {
  for (const args of [['--env'], ['--env', '--poll']]) {
    const { code, out } = await runScript(args);
    assert.notEqual(code, 0);
    assert.match(out, /--env/);
    assert.ok(!out.includes(FAKE_TOKEN));
  }
});

test(
  'скрипт: --env beta без health-watch.envs.json не береться з прикладу',
  { skip: hasLocalEnvs },
  async () => {
    const { code, out } = await runScript(['--env', 'beta']);
    assert.notEqual(code, 0);
    assert.match(out, /health-watch\.envs\.json/);
    assert.ok(!out.includes(FAKE_TOKEN));
  },
);

test('приклад середовищ: лише local і заглушки .invalid', () => {
  const map = JSON.parse(
    readFileSync(new URL('./health-watch.envs.example.json', import.meta.url), 'utf8'),
  );
  for (const [name, url] of Object.entries(map)) {
    if (name === 'local') assert.match(url, /^http:\/\/localhost[:/]/);
    else assert.match(new URL(url).hostname, /\.invalid$/, name);
  }
});

test(
  'скрипт: адреса .invalid відхиляється до будь-якого запиту',
  { skip: hasLocalEnvs },
  async () => {
    const { code, out } = await runScript([], { HEALTH_URL: 'https://beta.your-domain.invalid' });
    assert.notEqual(code, 0);
    assert.match(out, /\.invalid/);
  },
);

test('токен ніколи не потрапляє у вивід бібліотеки', () => {
  const s = snap('ok', [svc('a', 'ok', { message: 'fine' })]);
  const out = [
    ...renderTable(s),
    formatQuietLine(s),
    formatChangeLine({ id: 'a', from: 'ok', to: 'down', message: 'x', providerStatus: null }),
  ].join('\n');
  assert.ok(!out.includes(FAKE_TOKEN));
});

test('parseSnapshot відхиляє сміття і терпить зайві поля', () => {
  assert.throws(() => parseSnapshot({}));
  assert.throws(() => parseSnapshot(null));
  assert.equal(parseSnapshot({ ...raw('ok', [svc('a', 'ok')]), extra: 1 }).services.length, 1);
});

function listen(handler) {
  const server = createServer(handler);
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port })),
  );
}

test('скрипт: хибний токен - зрозуміле повідомлення, код != 0, токен не друкується', async () => {
  const { server, port } = await listen((req, res) => {
    res.statusCode = 401;
    res.end('{}');
  });
  const child = spawn(process.execPath, [SCRIPT, '--poll'], {
    env: { ...process.env, HEALTH_URL: `http://127.0.0.1:${port}`, HEALTH_TOKEN: FAKE_TOKEN },
  });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (out += d));
  const code = await new Promise((resolve) => child.on('close', resolve));
  server.close();
  assert.notEqual(code, 0);
  assert.match(out, /токен/i);
  assert.ok(!out.includes(FAKE_TOKEN));
});

test('скрипт: опитування друкує таблицю, токен іде лише в заголовку', async () => {
  let auth = '';
  const { server, port } = await listen((req, res) => {
    auth = req.headers.authorization ?? '';
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(raw('ok', [svc('mysql', 'ok', { kind: 'internal' })])));
  });
  const child = spawn(process.execPath, [SCRIPT, '--poll'], {
    env: { ...process.env, HEALTH_URL: `http://127.0.0.1:${port}`, HEALTH_TOKEN: FAKE_TOKEN },
  });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  await new Promise((resolve) => {
    const t = setInterval(
      () => out.includes('Загальний статус') && (clearInterval(t), resolve()),
      50,
    );
  });
  child.kill();
  server.close();
  assert.equal(auth, `Bearer ${FAKE_TOKEN}`);
  assert.ok(out.includes('mysql'));
  assert.ok(!out.includes(FAKE_TOKEN));
});

function fakeSocket() {
  const h = {};
  return {
    active: true,
    connects: 0,
    on(ev, fn) {
      h[ev] = fn;
    },
    emit(ev, ...a) {
      h[ev]?.(...a);
    },
    connect() {
      this.connects += 1;
    },
  };
}
function wire() {
  const socket = fakeSocket();
  const log = { out: [], fails: [], lost: 0, restored: 0, snaps: 0, timers: [] };
  attachSocketHandlers(socket, {
    fail: (m) => log.fails.push(m),
    out: (l) => log.out.push(l),
    markLost: () => log.lost++,
    markRestored: () => log.restored++,
    onSnapshot: () => log.snaps++,
    onChanged: () => {},
    authHint: 'AUTH',
    disabledHint: 'DISABLED',
    schedule: (fn, ms) => log.timers.push({ fn, ms }),
  });
  return { socket, log };
}

test('сокет: UNAUTHENTICATED і Invalid namespace - вихід з підказкою', () => {
  const a = wire();
  a.socket.emit('connect_error', new Error('UNAUTHENTICATED'));
  assert.deepEqual(a.log.fails, ['AUTH']);
  const b = wire();
  b.socket.emit('connect_error', new Error('Invalid namespace'));
  assert.deepEqual(b.log.fails, ['DISABLED']);
  assert.equal(b.log.timers.length, 0);
});

test('сокет: RATE_LIMITED - повтор з паузою, відновлено без повторної таблиці', () => {
  const { socket, log } = wire();
  socket.emit('health.snapshot', {});
  socket.active = false;
  socket.emit('connect_error', new Error('RATE_LIMITED'));
  assert.equal(log.fails.length, 0);
  assert.equal(log.lost, 1);
  assert.equal(log.timers.length, 1);
  log.timers[0].fn();
  assert.equal(socket.connects, 1);
  socket.emit('connect_error', new Error('TOO_MANY_CLIENTS'));
  assert.ok(log.timers[1].ms > log.timers[0].ms);
  socket.emit('connect');
  assert.equal(log.restored, 1);
  assert.equal(log.snaps, 1);
});
