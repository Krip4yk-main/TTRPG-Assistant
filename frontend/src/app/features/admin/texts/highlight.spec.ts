import { highlight } from './highlight';

const marked = (text: string, ...matches: [category: 'russian' | 'propaganda', match: string][]) =>
  highlight(
    text,
    matches.map(([category, match]) => ({ category, match })),
  )
    .map((p) => (p.hit ? `[${p.text}]` : p.text))
    .join('');

describe('highlight', () => {
  it('слова мови — цілі, незалежно від регістру; текст не змінюється', () => {
    expect(marked('Аа, ааб і\n  аа!', ['russian', 'аа'])).toBe('[Аа], ааб і\n  [аа]!');
  });

  it('довше слово виграє; фрагмент ніка — будь-де', () => {
    expect(marked('xабвx', ['propaganda', 'аб'], ['propaganda', 'абв'])).toBe('x[абв]x');
  });

  it('спецсимволи — буквально; розмітка лишається текстом', () => {
    expect(marked('a.*(b) <b>', ['propaganda', '.*('], ['propaganda', '<b>'])).toBe(
      'a[.*(]b) [<b>]',
    );
    expect(marked('a-b/c[d]\\e', ['propaganda', '-b/c[d]\\'])).toBe('a[-b/c[d]\\]e');
  });

  it('без причин або без збігу — один шматок', () => {
    expect(highlight('текст', [])).toEqual([{ text: 'текст', hit: false }]);
    expect(marked('текст', ['russian', 'нема'], ['russian', ''])).toBe('текст');
  });
});
