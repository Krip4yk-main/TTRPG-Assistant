import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import uk from '../i18n/uk.json' with { type: 'json' };

/**
 * Кожен код помилки, який бекенд може повернути на кнопку Telegram (`POST
 * /api/internal/telegram/action`: затвердити, відхилити, RSVP, голос), має текст у боті: інакше
 * людина бачить «спробуй пізніше» замість причини. Коди беруться з тексту самих функцій
 * бекенду, тож новий код без тексту тут не загубиться.
 */
const backend = (file: string): string =>
  readFileSync(new URL(`../../../backend/src/${file}`, import.meta.url), 'utf8').replace(
    /\r\n/g,
    '\n',
  );

/** Тіло функції верхнього рівня: від оголошення до рядка з самою `}`. */
function functionBody(source: string, name: string): string {
  const start = source.search(new RegExp(`^(export )?async function ${name}\\(`, 'm'));
  expect(start, `function ${name}`).toBeGreaterThanOrEqual(0);
  const end = source.indexOf('\n}\n', start);
  expect(end, `end of ${name}`).toBeGreaterThan(start);
  return source.slice(start, end);
}

const SOURCES: Record<string, string[]> = {
  'internal/telegram-actions.routes.ts': ['actorOf', 'decide'],
  'applications/applications.service.ts': [
    'approveApplication',
    'rejectApplication',
    'loadForGm',
    'lockGame',
    'dtoById',
  ],
  'sessions/rsvp.ts': ['setRsvp'],
  'scheduling/polls.service.ts': [
    'vote',
    'pollIdOfOption',
    'loadPollRow',
    'loadViewableGame',
    'pollDto',
  ],
};

/** Лише для зіпсованого тіла запиту: кнопка бота такого не надішле. */
const UNREACHABLE = ['VALIDATION'];

function reachableCodes(): Set<string> {
  const codes = new Set<string>();
  for (const [file, names] of Object.entries(SOURCES)) {
    const source = backend(file);
    for (const name of names) {
      for (const m of functionBody(source, name).matchAll(/new AppError\(\s*\d+,\s*'(\w+)'/g)) {
        codes.add(m[1]!);
      }
    }
  }
  for (const code of UNREACHABLE) codes.delete(code);
  return codes;
}

describe('Telegram action error texts', () => {
  it('every code of approve / reject / RSVP / vote has its own text', () => {
    const codes = reachableCodes();
    // Розбір справді знаходить коди всіх чотирьох дій.
    for (const code of [
      'APPLICATION_CLOSED',
      'GAME_PAUSED',
      'GAME_ALREADY_HELD',
      'SESSION_INVALID_STATE',
      'POLL_CLOSED',
    ]) {
      expect(codes).toContain(code);
    }
    const texts: Record<string, string> = uk.actions.errors;
    expect([...codes].filter((c) => !texts[c])).toEqual([]);
  });
});
