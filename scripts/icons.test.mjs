// Сторож підмножини шрифту іконок: кожна іконка з коду фронтенду є в списку, а шрифт зібрано саме з
// цього списку. Падає — запустіть `npm run icons` (потрібен Python з fonttools і brotli).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FONT_DIR, STAMP_FILE, listHash, readList, usedIcons } from './icons-lib.mjs';

test('every icon used by the frontend is in the subset list', () => {
  const list = new Set(readList());
  const missing = usedIcons().filter((n) => !list.has(n));
  assert.deepEqual(missing, [], `Нові іконки без шрифту: ${missing.join(', ')} — npm run icons`);
});

test('the subset font was built from the current list', () => {
  assert.ok(existsSync(join(FONT_DIR, 'material-symbols-outlined-subset.woff2')));
  const stamp = JSON.parse(readFileSync(STAMP_FILE, 'utf8'));
  assert.equal(
    stamp.sha256,
    listHash(readList()),
    'Список змінено без перезбирання — npm run icons',
  );
});

test('styles load the subset, not the full package font', () => {
  const styles = readFileSync(join(FONT_DIR, '..', '..', 'styles.less'), 'utf8');
  assert.match(styles, /material-symbols-outlined-subset\.woff2/);
  assert.doesNotMatch(styles, /@material-symbols\/font-400/);
});
