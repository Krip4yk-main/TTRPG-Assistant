import uk from '../../../assets/i18n/uk.json';

/** Усі рядки словника з шляхом ключа; `promoAlt` — опис картинки, доки її не перемальовано. */
function strings(node: unknown, path = ''): [string, string][] {
  if (typeof node === 'string') return [[path, node]];
  if (node && typeof node === 'object') {
    return Object.entries(node).flatMap(([k, v]) => strings(v, path ? `${path}.${k}` : k));
  }
  return [];
}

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

describe('uk.json сайту: голос', () => {
  const all = strings(uk).filter(([path]) => !path.endsWith('promoAlt'));

  it('не містить «кампейн» — лише «кампанія»', () => {
    expect(all.filter(([, v]) => /кампейн/iu.test(v)).map(([p]) => p)).toEqual([]);
  });

  it('не звертається на «ти»', () => {
    expect(all.filter(([, v]) => SINGULAR_YOU.test(v)).map(([p]) => p)).toEqual([]);
  });

  it('не містить наказових форм і дієслів однини', () => {
    expect(all.filter(([, v]) => SINGULAR_VERBS.test(v)).map(([p]) => p)).toEqual([]);
  });

  it('не містить родових форм читача на кшталт «грав(-ла)» чи «ознайомився(-лась)»', () => {
    expect(all.filter(([, v]) => /\(-?[а-яіїєґ]{1,5}\)/u.test(v)).map(([p]) => p)).toEqual([]);
  });
});
