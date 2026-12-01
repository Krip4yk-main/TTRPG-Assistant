import { LEGAL_DOCS } from '@nri/shared';
import { LEGAL_OWNER, legalSpans, type LegalBlock, type LegalText } from './legal-text';
import { PRIVACY_TEXT } from './privacy.uk';
import { TERMS_TEXT } from './terms.uk';

const lines = (b: LegalBlock): readonly string[] =>
  b === 'contact' ? [] : 'p' in b ? [b.p] : 'ul' in b ? b.ul : b.table.flat();
const all = (t: LegalText) => [t.intro, ...t.sections.flatMap((s) => s.blocks.flatMap(lines))];
const TEXTS = { privacy: PRIVACY_TEXT, terms: TERMS_TEXT };
const PAGES = [
  '/privacy',
  '/terms',
  '/account',
  '/profile/edit',
  '/settings/notifications',
  '/achievements',
  '/looking',
  '/report',
  '/about',
];

describe('правові тексти', () => {
  it('описують чинну редакцію (нова версія — новий текст)', () => {
    expect(PRIVACY_TEXT.version).toBe(LEGAL_DOCS.privacy);
    expect(TERMS_TEXT.version).toBe(LEGAL_DOCS.terms);
  });

  it('володілець — дослівно', () => {
    expect(LEGAL_OWNER).toBe('ФОП Михальченко Вячеслав / PE Mykhalchenko Viacheslav');
  });

  it('якорі унікальні, посилання ведуть на наявні сторінки й розділи', () => {
    for (const t of Object.values(TEXTS)) {
      const ids = t.sections.map((s) => s.id);
      expect(new Set(ids).size).toBe(ids.length);
      for (const s of all(t).flatMap(legalSpans)) {
        if (!s.path) {
          expect(s.text).not.toMatch(/[[\]*]/);
          continue;
        }
        expect(PAGES).toContain(s.path);
        if (!s.fragment) continue;
        const target = TEXTS[s.path.slice(1) as keyof typeof TEXTS];
        expect(target.sections.map((x) => x.id)).toContain(s.fragment);
      }
    }
    // На цей розділ веде форма «Моїх меж».
    expect(PRIVACY_TEXT.sections.map((s) => s.id)).toContain('limits');
  });

  it('рядки таблиць однакової довжини', () => {
    for (const b of Object.values(TEXTS).flatMap((t) => t.sections.flatMap((s) => s.blocks))) {
      if (b === 'contact' || !('table' in b)) continue;
      expect(new Set(b.table.map((r) => r.length)).size).toBe(1);
    }
  });

  it('не містять адреси пошти й обіцянок без порушень', () => {
    const text = Object.values(TEXTS).flatMap(all).join('\n');
    expect(text).not.toMatch(/@/);
    expect(text).not.toMatch(/не порушує|жодних порушень|гарантуємо/iu);
  });

  it('legalSpans: посилання з якорем і без, текст довкола', () => {
    expect(legalSpans('**x:** y')).toEqual([{ text: 'x:', strong: true }, { text: ' y' }]);
    expect(legalSpans('a [b](/privacy#limits), [c](/terms).')).toEqual([
      { text: 'a ' },
      { text: 'b', path: '/privacy', fragment: 'limits' },
      { text: ', ' },
      { text: 'c', path: '/terms' },
      { text: '.' },
    ]);
  });
});
