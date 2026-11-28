// Трекер стану сервісів у терміналі (План 25): таблиця на старті, далі лише зміни.
//
//   HEALTH_TOKEN=... HEALTH_URL=http://localhost:3000 node scripts/health-watch.mjs
//   HEALTH_TOKEN=... node scripts/health-watch.mjs --env beta     (адреси — scripts/health-watch.envs.json;
//                                                                  приклад лише для local)
//   node scripts/health-watch.mjs --poll                          (лише опитування, без WebSocket)
//
// Джерело: Socket.IO-простір імен /health, якщо знайдено socket.io-client (необов'язкова залежність,
// шукається з поточної теки), інакше — опитування GET /api/health/services раз на 30 с.
// Токен ніколи не друкується. Вихід — Ctrl+C; хибний токен — повідомлення й код 1.
import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import {
  applyEvent,
  attachSocketHandlers,
  changesFromEvent,
  clock,
  colorEnabled,
  diffSnapshots,
  formatChangeLine,
  formatOverallLine,
  formatQuietLine,
  parseSnapshot,
  renderTable,
} from './health-watch-lib.mjs';

const POLL_MS = 30_000;
const QUIET_MS = 60 * 60 * 1000;
const color = colorEnabled();
const token = process.env.HEALTH_TOKEN ?? '';

const args = process.argv.slice(2);
const forcePoll = args.includes('--poll');
const envIdx = args.indexOf('--env');
const envName = envIdx >= 0 ? args[envIdx + 1] : undefined;

function fail(message) {
  console.error(message);
  process.exit(1);
}

if (envIdx >= 0 && (!envName || envName.startsWith('--'))) {
  fail('Після --env потрібна назва середовища, наприклад: --env beta.');
}

function resolveBaseUrl() {
  if (envName) {
    const dir = new URL('.', import.meta.url);
    const local = new URL('health-watch.envs.json', dir);
    const example = new URL('health-watch.envs.example.json', dir);
    // Приклад містить лише локальну адресу й заглушки: токен не має піти на чужий хост.
    const file = existsSync(local) ? local : envName === 'local' ? example : null;
    if (!file) {
      fail(
        `Немає scripts/health-watch.envs.json для середовища «${envName}». ` +
          'Скопіюйте scripts/health-watch.envs.example.json у scripts/health-watch.envs.json і впишіть справжні адреси.',
      );
    }
    const map = JSON.parse(readFileSync(file, 'utf8'));
    if (typeof map[envName] !== 'string') {
      fail(`Невідоме середовище «${envName}». Доступні: ${Object.keys(map).join(', ')}.`);
    }
    return map[envName];
  }
  return process.env.HEALTH_URL ?? '';
}

function hostIsPlaceholder(url) {
  try {
    return new URL(url).hostname.toLowerCase().endsWith('.invalid');
  } catch {
    return false;
  }
}

const baseUrl = resolveBaseUrl().replace(/\/+$/, '');
if (hostIsPlaceholder(baseUrl)) {
  fail(
    'Адреса середовища — заглушка (.invalid): впишіть справжню в scripts/health-watch.envs.json.',
  );
}
if (!baseUrl) fail('Вкажіть HEALTH_URL (наприклад http://localhost:3000) або --env <назва>.');
if (!token) fail('Вкажіть HEALTH_TOKEN (той самий, що в env бекенду).');

const AUTH_HINT = 'Токен відхилено: перевірте HEALTH_TOKEN (він має збігатися з токеном сервера).';
const DISABLED_HINT = 'Сервер не має HEALTH_TOKEN: ендпоінт стану вимкнено (404).';

let current = null; // останній відомий знімок
let lastOutputAt = Date.now();
let connectionLost = false;

function out(line) {
  lastOutputAt = Date.now();
  console.log(line);
}

function printTable(snapshot) {
  for (const l of renderTable(snapshot, { color })) out(l);
}

function printDiff({ changes, overall }) {
  for (const c of changes) out(formatChangeLine(c, { color }));
  if (overall) out(formatOverallLine(overall, { color }));
}

function onSnapshot(raw) {
  const next = parseSnapshot(raw);
  if (!current) printTable(next);
  else printDiff(diffSnapshots(current, next));
  current = next;
}

function onChanged(event) {
  if (!current) return;
  printDiff(changesFromEvent(event));
  current = applyEvent(current, event);
}

function markLost(reason) {
  if (connectionLost) return;
  connectionLost = true;
  out(`${clock()}  з'єднання втрачено${reason ? ` (${reason})` : ''}, пробую знову`);
}

function markRestored() {
  if (!connectionLost) return;
  connectionLost = false;
  out(`${clock()}  з'єднання відновлено`);
}

setInterval(() => {
  if (current && !connectionLost && Date.now() - lastOutputAt >= QUIET_MS)
    out(formatQuietLine(current));
}, 60_000).unref();

async function pollOnce() {
  const res = await fetch(`${baseUrl}/api/health/services`, {
    headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
    signal: AbortSignal.timeout(10_000),
  });
  if (res.status === 401) fail(AUTH_HINT);
  if (res.status === 404) fail(DISABLED_HINT);
  if (res.status === 429) throw new Error('забагато спроб (429)');
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  markRestored();
  onSnapshot(await res.json());
}

function startPolling() {
  const tick = async () => {
    try {
      await pollOnce();
    } catch (e) {
      markLost(e instanceof Error ? e.message : 'помилка');
    }
  };
  void tick();
  setInterval(tick, POLL_MS);
}

function loadSocketClient() {
  for (const base of [process.cwd() + '/', import.meta.url]) {
    try {
      return createRequire(base)('socket.io-client').io;
    } catch {
      /* пробуємо далі */
    }
  }
  return null;
}

function startSocket(io) {
  const socket = io(`${baseUrl}/health`, {
    transports: ['websocket'],
    auth: { token },
    reconnectionDelayMax: 10_000,
  });
  attachSocketHandlers(socket, {
    fail,
    out: (l) => out(`${clock()}  ${l}`),
    markLost,
    markRestored,
    onSnapshot,
    onChanged,
    authHint: AUTH_HINT,
    disabledHint: DISABLED_HINT,
    schedule: (fn, ms) => setTimeout(fn, ms),
  });
}

const io = forcePoll ? null : loadSocketClient();
if (io) startSocket(io);
else startPolling();
