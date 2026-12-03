import {
  layoutVariants,
  normalize,
  systemMatcher,
  systemSearchText,
  textScorer,
  transliterate,
} from './text-match';

const sys = (name: string, slug: string) => ({ name, slug });
const dnd = sys('D&D 5e (2014)', 'dnd5e-2014');
const dagger = sys('Daggerheart', 'daggerheart');
const pole = sys('Дике Поле', 'dyke-pole');
const mork = sys('Mörk Borg', 'mork-borg');
const savage = sys('Savage Worlds', 'savage-worlds');
const navi = sys('Нав’ї', 'navi');
const fate = sys('Fate', 'fate');
const cpred = sys('Cyberpunk RED', 'cyberpunk-red');
const mothership = sys('Mothership', 'mothership');
const ring = sys('The One Ring 2e', 'one-ring-2e');
const dune = sys('Dune: Adventures in the Imperium', 'dune-2d20');
const dw = sys('Dungeon World', 'dungeon-world');
const rq = sys('RuneQuest: Roleplaying in Glorantha', 'runequest');
const dragonbane = sys('Dragonbane', 'dragonbane');
const all = [
  dnd,
  dagger,
  pole,
  mork,
  savage,
  navi,
  fate,
  cpred,
  mothership,
  ring,
  dune,
  dw,
  rq,
  dragonbane,
];

const find = (q: string) => all.filter(systemMatcher(q)).map((s) => s.slug);

describe('text-match', () => {
  it('normalizes case, diacritics, apostrophes and punctuation', () => {
    expect(normalize('  Mörk  Borg! ')).toBe('mork borg');
    expect(normalize('Нав’ї')).toBe('наві');
    expect(normalize('D&D 5e (2014)')).toBe('d d 5e 2014');
  });

  it('switches keyboard layouts both ways and transliterates Ukrainian', () => {
    expect(layoutVariants('вфппук')).toContain('dagger');
    expect(layoutVariants('lbrt')).toContain('дике');
    expect(transliterate('дике поле')).toBe('dyke pole');
  });

  it('empty query matches everything', () => {
    expect(find('')).toHaveLength(all.length);
    expect(find('   ')).toHaveLength(all.length);
  });

  it('finds by part of the name, by code and by words in any order', () => {
    expect(find('dagg')).toEqual(['daggerheart']);
    expect(find('DND')).toEqual(['dnd5e-2014']);
    expect(find('worlds savage')).toEqual(['savage-worlds']);
    expect(find('2014')).toEqual(['dnd5e-2014']);
  });

  it('forgives one typo in a word of 4+ letters, not in short ones', () => {
    expect(find('dagegr')).toEqual(['daggerheart']);
    expect(find('savgae')).toEqual(['savage-worlds']);
    // «Dungeons & Dragons» (псевдонім D&D) — теж законний збіг.
    expect(find('drgon')).toEqual(['dnd5e-2014', 'dragonbane']);
    expect(find('xyz')).toEqual([]);
    // 4 літери — без помилок: «dune» не тягне RuneQuest.
    expect(find('dune')).not.toContain('runequest');
  });

  it('wrong layout, latin for Ukrainian names, diacritics and Ukrainian aliases', () => {
    expect(find('вфппук')).toEqual(['daggerheart']);
    expect(find('dyke pole')).toEqual(['dyke-pole']);
    expect(find('lbrt')).toEqual(['dyke-pole']);
    expect(find('mork')).toEqual(['mork-borg']);
    expect(find('морк')).toEqual(['mork-borg']);
    expect(find('шалені')).toEqual(['savage-worlds']);
    expect(find('днд')).toEqual(['dnd5e-2014']);
    expect(find('нав’ї')).toEqual(['navi']);
    expect(find('наві')).toEqual(['navi']);
  });

  it('one or two letters match only word starts; d&d; no junk from the other layout', () => {
    expect(find('f')).toEqual(['fate']);
    expect(find('d&d')).toEqual(['dnd5e-2014']);
    expect(find('кібер')).toEqual(['cyberpunk-red']);
  });

  it('scores: exact and prefix names first, then word starts', () => {
    const score = (q: string, s: { name: string; slug: string }) =>
      textScorer(q)([s.name, ...systemSearchText(s.slug).split(' | ')]);
    expect(score('dune', dune)).toBeGreaterThan(score('dune', dw));
    expect(score('fate', fate)).toBeGreaterThan(score('fate', dagger));
    expect(score('', dune)).toBe(1);
  });
});
