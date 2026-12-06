// Іконки Material Symbols, які показує сайт, — для підмножини шрифту (`npm run icons`) і тесту-сторожа.
// Шрифт вмикає іконку лігатурою з її назви, тож назви збираються з коду фронтенду: текст
// `<mat-icon>назва</mat-icon>` і будь-які рядкові літерали ('назва', "назва"), що є назвою іконки.
// Зайве слово, яке випадково збіглося з назвою іконки, лише трохи збільшує шрифт — це безпечно;
// пропущена іконка показалась би текстом, тому збирач навмисно широкий.
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

export const ROOT = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
export const FONT_SRC = join(
  ROOT,
  'node_modules/@material-symbols/font-400/material-symbols-outlined.woff2',
);
export const FONT_DIR = join(ROOT, 'frontend/src/styles/icons');
export const LIST_FILE = join(FONT_DIR, 'material-symbols-icons.txt');
export const STAMP_FILE = join(FONT_DIR, 'material-symbols-subset.json');
/** Назви всіх лігатур шрифту (пише `npm run icons`; список у типах пакета неповний). */
export const NAMES_FILE = join(FONT_DIR, 'material-symbols-all-names.txt');

/** Усі назви іконок шрифту — з таблиці лігатур самого шрифту (файл пише `npm run icons`). */
export function allIconNames() {
  return new Set(readFileSync(NAMES_FILE, 'utf8').split(/\r?\n/).filter(Boolean));
}

function* sourceFiles(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* sourceFiles(p);
    else if (/\.(ts|html)$/.test(name) && !/\.spec\.ts$/.test(name)) yield p;
  }
}

/** Назви іконок, ужиті в коді фронтенду (відсортовані). */
export function usedIcons(names = allIconNames()) {
  const found = new Set();
  for (const file of sourceFiles(join(ROOT, 'frontend/src'))) {
    const text = readFileSync(file, 'utf8');
    for (const m of text.matchAll(/(['"`])([a-z0-9_]+)\1/g)) if (names.has(m[2])) found.add(m[2]);
    for (const m of text.matchAll(/>\s*([a-z0-9_]+)\s*<\/mat-icon>/g))
      if (names.has(m[1])) found.add(m[1]);
  }
  return [...found].sort();
}

/** Відбиток списку — підмножина шрифту має бути зібрана саме з нього. */
export const listHash = (list) => createHash('sha256').update(list.join('\n')).digest('hex');

export function readList() {
  return readFileSync(LIST_FILE, 'utf8')
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
}
