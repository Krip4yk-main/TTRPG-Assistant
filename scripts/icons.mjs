// `npm run icons`: збирає іконки сайту й перебудовує підмножину шрифту Material Symbols
// (frontend/src/styles/icons). Запускати після додавання нової іконки — тест `icons.test.mjs` нагадає.
import { mkdirSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import {
  FONT_DIR,
  FONT_SRC,
  LIST_FILE,
  NAMES_FILE,
  ROOT,
  STAMP_FILE,
  listHash,
  usedIcons,
} from './icons-lib.mjs';

const python = (args) =>
  spawnSync('python', [join(ROOT, 'scripts/subset-icons.py'), ...args], {
    stdio: 'inherit',
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
  });

mkdirSync(FONT_DIR, { recursive: true });
const names = python(['--names', FONT_SRC, NAMES_FILE]);
if (names.status !== 0) process.exit(names.status ?? 1);
const list = usedIcons();
writeFileSync(LIST_FILE, list.join('\n') + '\n');
const out = join(FONT_DIR, 'material-symbols-outlined-subset.woff2');
const py = python([FONT_SRC, LIST_FILE, out]);
if (py.status !== 0) process.exit(py.status ?? 1);
writeFileSync(
  STAMP_FILE,
  JSON.stringify({ icons: list.length, sha256: listHash(list) }, null, 2) + '\n',
);
console.log(`Підмножину зібрано: ${list.length} іконок → ${out}`);
