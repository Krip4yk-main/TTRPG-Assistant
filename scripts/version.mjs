// Версія сервісу: `MAJOR.MINOR.PATCH[-позначка]` (див. docs/ops/version.md).
//
//   node scripts/version.mjs                        — локально: 0.31.4-local
//   VERSION_CHANNEL=beta node scripts/version.mjs   — CI (гілка beta або main): 0.31.4-beta
//
// MAJOR.MINOR — файл VERSION у корені. PATCH рахує git: скільки комітів (усіх предків, не лише
// перших) додалося після коміту, що поставив це значення VERSION. Якщо таких комітів кілька
// (паралельні гілки, повернення значення), береться найбільше число: у нащадка набір таких комітів
// не менший, а від кожного з них комітів більше, тож після будь-якого злиття — і перемотуванням, і
// комітом — число лише зростає. Неповна історія чи взагалі без git — `x`, ніколи не хибне число.
// Без залежностей: скрипт копіюється і в образи Docker (там git немає).
import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Єдиний дозволений вигляд версії (той самий — `APP_VERSION_PATTERN` у shared). */
export const VERSION_PATTERN = /^\d+\.\d+\.(\d+|x)(-(beta|dev|local))?$/;

const BASE_PATTERN = /^(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,3})$/;
const CHANNELS = ['main', 'beta', ''];
const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

/**
 * Рядок версії. `patch: null` — невідомий (`x`); `channel` — гілка деплою (`main` | `beta`) або
 * порожньо (локально). До першого релізу (MAJOR 0) обидві гілки — `-beta`; далі `main` — без
 * позначки, `beta` — `-dev`.
 */
export function computeVersion({ base, patch, channel = '' }) {
  if (!BASE_PATTERN.test(base)) throw new Error('VERSION: очікується MAJOR.MINOR');
  if (patch !== null && !(Number.isSafeInteger(patch) && patch >= 0))
    throw new Error('patch: очікується ціле число або null');
  if (!CHANNELS.includes(channel)) throw new Error('VERSION_CHANNEL: очікується main або beta');
  const released = !base.startsWith('0.');
  const label = !channel ? '-local' : !released ? '-beta' : channel === 'beta' ? '-dev' : '';
  return `${base}.${patch ?? 'x'}${label}`;
}

/** PATCH для `base` у репозиторії з коренем `root`; `null`, якщо точно знати його не можна. */
export function countPatch(root, base) {
  // GIT_DIR тощо (хуки git) вказували б на інший репозиторій.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));
  const git = (...args) =>
    execFileSync('git', args, {
      cwd: root,
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 10_000,
      windowsHide: true,
    }).trim();
  try {
    if (git('rev-parse', '--is-shallow-repository') !== 'false') return null;
    // Тека — корінь репозиторію, а не щось усередині чужого.
    if (git('rev-parse', '--show-prefix') !== '') return null;
    // Уміст VERSION у кожному коміті, що його змінював, — одним викликом git (раніше — `git show`
    // на кожен коміт історії, що на Windows уже займало секунди). Файл — один рядок, тож доданий
    // рядок у різниці коміту і є його VERSION; коміт, що видалив файл, рядка не додає.
    const log = git(
      'log',
      '--full-history',
      '--format=commit %H',
      '-p',
      '--unified=0',
      'HEAD',
      '--',
      'VERSION',
    );
    const matches = [];
    let commit = null;
    for (const line of log.split('\n')) {
      if (line.startsWith('commit ')) commit = line.slice(7).trim();
      else if (commit && line.startsWith('+') && !line.startsWith('+++')) {
        if (line.slice(1).trim() === base) matches.push(commit);
        commit = null;
      }
    }
    const counts = matches.map((c) => Number(git('rev-list', '--count', `${c}..HEAD`)));
    return counts.length ? Math.max(...counts) : null;
  } catch {
    return null;
  }
}

/** Версія теперішнього коду: VERSION + git (без `VERSION_CHANNEL` — `-local`). */
export function currentVersion({ root = ROOT, channel = process.env.VERSION_CHANNEL ?? '' } = {}) {
  const base = readFileSync(join(root, 'VERSION'), 'utf8').trim();
  return computeVersion({ base, patch: countPatch(root, base), channel });
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(currentVersion());
}
