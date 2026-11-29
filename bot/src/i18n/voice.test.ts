import { describe, expect, it } from 'vitest';
import { strings } from '../../test/voice-rules.js';
import uk from './uk.json' with { type: 'json' };
import { VOICES } from './voices.js';

// Межі слів — Unicode-обхідні перевірки: `\b` для кирилиці не працює.
const word = (alt: string) =>
  new RegExp(String.raw`(?<![\p{L}\p{N}'’ʼ-])(?:${alt})(?![\p{L}\p{N}'’ʼ-])`, 'iu');

const SINGULAR_YOU = word(
  [
    'ти',
    'тебе',
    'тобі',
    'тобою',
    'твій',
    'твоя',
    'твоє',
    'твої',
    'твого',
    'твоєї',
    'твоїй',
    'твоєму',
    'твою',
    'твоїм',
    'твоїх',
    'твоїми',
    'твоєю',
  ].join('|'),
);

/** Наказові форми й дієслова однини, що траплялися в словниках до переходу на «ви». */
const SINGULAR_VERBS = word(
  [
    "відкрий|обери|перейди|відв['’]яжи|прив['’]яжи|напиши|згенеруй|спробуй|заповни|додай|перевір",
    'збережи|уточни|перенеси|зупини|відміть|закрий|заверши|вкажи|відповідай|оціни|поверни',
    'подивись|можеш|будеш|зможеш|хочеш|маєш|встигнеш|захочеш|знаєш|бачиш|вмієш',
    String.raw`не\s+засмучуйся`,
  ].join('|'),
);

describe('i18n бота: голос', () => {
  // Спільний словник і голоси дизайнів; `promoAlt` — опис картинки, доки її не перемальовано.
  const all = [...strings(uk), ...strings(VOICES)].filter(([path]) => !path.endsWith('promoAlt'));

  it('не містить «кампейн» — лише «кампанія»', () => {
    expect(all.filter(([, v]) => /кампейн/iu.test(v)).map(([p]) => p)).toEqual([]);
  });

  it('не звертається на «ти»', () => {
    expect(all.filter(([, v]) => SINGULAR_YOU.test(v)).map(([p]) => p)).toEqual([]);
  });

  it('не містить наказових форм і дієслів однини', () => {
    expect(all.filter(([, v]) => SINGULAR_VERBS.test(v)).map(([p]) => p)).toEqual([]);
  });

  it('не містить родових форм читача на кшталт «грав(-ла)»', () => {
    expect(all.filter(([, v]) => /\p{L}\(-?\p{L}{1,3}\)/u.test(v)).map(([p]) => p)).toEqual([]);
  });
});
