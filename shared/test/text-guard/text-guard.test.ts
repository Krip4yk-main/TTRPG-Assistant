import { describe, expect, it } from 'vitest';
import { checkNickname, checkPublicText, type GuardVerdict } from '../../src/text-guard/index.js';
import { fold } from '../../src/text-guard/normalize.js';
import { NICKNAME_RULES } from '../../src/text-guard/rules.js';
import * as mainEntry from '../../src/index.js';
import { completeProfileSchema } from '../../src/schemas/auth.js';
import * as names from './fixtures/good-names.js';
import * as goodWords from './fixtures/good-words.js';
import { BAD_NICKS, OPPOSING_NICKS, SUSPECT_NICKS } from './fixtures/nicks.js';
import {
  BAD_INCITEMENT,
  BAD_PRAISE,
  BAD_SLURS,
  OK_OPPOSING,
  SLUR_TRAPS,
} from './fixtures/slurs.js';
import { OTHER_TEXTS, RUSSIAN_TEXTS, UKRAINIAN_TEXTS } from './fixtures/texts.js';

const split = (list: string): string[] => list.trim().split(/\s+/);
const GOOD = [...new Set([...Object.values(names), ...Object.values(goodWords)].flatMap(split))];

/** Ті, що дали не очікуваний вердикт: у звіті тесту видно лише їх. */
const unexpected = (
  list: readonly string[],
  check: (value: string) => { verdict: GuardVerdict },
  ...expected: GuardVerdict[]
): string[] => list.filter((value) => !expected.includes(check(value).verdict));

/** Детермінований генератор (mulberry32). */
function random(seed: number): (max: number) => number {
  let state = seed;
  return (max) => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * max);
  };
}

const pick = (next: (max: number) => number, from: string): string => from[next(from.length)]!;

/** Великі набори: на повільному CI довше за типові 5 с. */
const LARGE = 60_000;

describe('checkNickname: звичайні ніки', () => {
  it('імена, топоніми, НРІ, слова — без заборон і підозр', () => {
    expect(GOOD.length).toBeGreaterThan(3500);
    expect(unexpected(GOOD, checkNickname, 'ok')).toEqual([]);
  });

  it(
    'пари слів через розділювач, велику літеру чи з числом — без збігів на стику',
    () => {
      const next = random(37);
      const pairs: string[] = [];
      while (pairs.length < 20_000) {
        const [a, b] = [GOOD[next(GOOD.length)]!, GOOD[next(GOOD.length)]!];
        const nick = a + ['_', '.', '-', ''][next(4)]! + b + (next(3) === 0 ? next(3000) : '');
        if (nick.length <= 32) pairs.push(nick);
      }
      const wrong = unexpected(pairs, checkNickname, 'ok');
      // Число 1488 могло випасти чесно — його й мають блокувати.
      expect(wrong.filter((nick) => !nick.endsWith('1488'))).toEqual([]);
    },
    LARGE,
  );

  it(
    '20 000 псевдовипадкових ніків — жодної заборони',
    () => {
      const next = random(2026);
      const syllable = (consonants: string, vowels: string): string =>
        pick(next, consonants) + pick(next, vowels) + (next(4) === 0 ? pick(next, consonants) : '');
      const repeat = (count: number, part: () => string): string =>
        Array.from({ length: count }, part).join('');
      const letters = (alphabet: string) => () => repeat(5 + next(12), () => pick(next, alphabet));
      const kinds = [
        () => repeat(2 + next(4), () => syllable('бвгдзклмнпрстфхчш', 'аеиіоу')),
        () => repeat(2 + next(4), () => syllable('bcdfghjklmnprstvwz', 'aeiouy')),
        letters('abcdefghijklmnopqrstuvwxyz'),
        letters('abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMN0123456789_.-'),
        letters('абвгґдеєжзиіїйклмнопрстуфхцчшщьюя0123456789_'),
      ];
      const nicks = Array.from({ length: 20_000 }, (_, i) => kinds[i % kinds.length]!());
      expect(unexpected(nicks, checkNickname, 'ok', 'suspect')).toEqual([]);
    },
    LARGE,
  );

  it('збіг через межу слова, що починається чи кінчається всередині слова, не рахується', () => {
    const nicks = split(
      'Береза_Донбасська Roman_Alfa Сон_Рось Мінерал_Генерал Pen_Island Хрис.Сек.Сон',
    );
    expect(unexpected(nicks, checkNickname, 'ok')).toEqual([]);
  });

  it('порожній, довгий і дивний рядок не ламають перевірку', () => {
    for (const nick of [
      '',
      '___',
      '🐉🐉🐉',
      '\ud800',
      'a'.repeat(10_000),
      '7'.repeat(500),
      '1488'.repeat(500) + '1',
    ]) {
      expect(checkNickname(nick).verdict).toBe('ok');
    }
  });
});

describe('checkNickname: словник', () => {
  it('обходи: мішані абетки, цифри, розділювачі, повтори', () => {
    const bad = split(BAD_NICKS);
    expect(unexpected(bad, checkNickname, 'block')).toEqual([]);
    // Приклади — ніки, які схема й справді пропускає (крім комбінованого знака).
    const { nickname } = completeProfileSchema.shape;
    const valid = bad.filter((nick) => nickname.safeParse(nick).success);
    expect(valid.length).toBeGreaterThan(bad.length * 0.95);
  });

  it('кожна форма словника спрацьовує сама, рівень — за правилом', () => {
    const wrong = NICKNAME_RULES.flatMap((rule) =>
      unexpected(split(rule.forms), checkNickname, rule.level ?? 'block'),
    );
    expect(wrong).toEqual([]);
  });

  it('довгі форми витримують розділювачі, регістр, число й розтягування', () => {
    const variants = NICKNAME_RULES.filter(({ level }) => level === undefined)
      .flatMap((rule) => split(rule.forms))
      .filter((form) => fold(form).length >= 5)
      .flatMap((form) => [
        [...form].join('_'),
        [...form].map((ch, i) => (i % 2 ? ch.toUpperCase() : ch)).join(''),
        form.toUpperCase(),
        `${form}2024`,
        form.slice(0, 2) + form.charAt(1).repeat(3) + form.slice(2),
      ]);
    expect(variants.length).toBeGreaterThan(2000);
    expect(unexpected(variants, checkNickname, 'block')).toEqual([]);
  });

  it('образи груп людей, заклики й хвала — заборона', () => {
    for (const list of [BAD_SLURS, BAD_INCITEMENT, BAD_PRAISE]) {
      expect(unexpected(split(list), checkNickname, 'block')).toEqual([]);
    }
    expect(checkNickname('faggot').reasons).toEqual([{ category: 'slur', match: 'faggot' }]);
  });

  it('пастки образ і закликів — жодної заборони й підозри', () => {
    const traps = split(SLUR_TRAPS);
    expect(traps.length).toBeGreaterThan(300);
    expect(unexpected(traps, checkNickname, 'ok')).toEqual([]);
    expect(unexpected(split(OK_OPPOSING), checkNickname, 'ok')).toEqual([]);
  });

  it('двозначне — лише підозра', () => {
    expect(unexpected(split(SUSPECT_NICKS), checkNickname, 'suspect')).toEqual([]);
  });

  it('проти держави-агресора — дозволено', () => {
    const nicks = split(OPPOSING_NICKS);
    expect(unexpected(nicks, checkNickname, 'ok', 'suspect')).toEqual([]);
    const reasons = nicks.flatMap((nick) => checkNickname(nick).reasons);
    expect(reasons.filter(({ category }) => category !== 'russian')).toEqual([]);
  });

  it('заперечення не рятує гасло, а лайка поза таким змістом лишається забороною', () => {
    for (const nick of ['stop_nato_слава_россии', 'anti_nato_putin', 'хуй_на_палиці']) {
      expect(checkNickname(nick).verdict).toBe('block');
    }
  });

  it('причина — фрагмент ніка як є, без повторів', () => {
    expect(checkNickname('xx_PuT1N_xx').reasons).toEqual([
      { category: 'propaganda', match: 'PuT1N' },
    ]);
    expect(checkNickname('Руслан')).toEqual({ verdict: 'ok', reasons: [] });
  });

  it('категорії словника — не для текстів', () => {
    expect(checkPublicText('Гра про секс, росію та Путіна').verdict).toBe('ok');
  });
});

it('модуль не входить у головний вхід пакета (словник не потрапляє на сайт)', () => {
  expect(Object.keys(mainEntry)).not.toContain('checkNickname');
});

describe('checkPublicText', () => {
  it('українська, зокрема сленг, суржик і цитати — жодної заборони', () => {
    expect(UKRAINIAN_TEXTS.length).toBeGreaterThanOrEqual(30);
    expect(unexpected(UKRAINIAN_TEXTS, checkPublicText, 'ok', 'suspect')).toEqual([]);
    expect(checkPublicText(UKRAINIAN_TEXTS.join('\n')).verdict).toBe('suspect');
  });

  it('інші мови — жодної заборони', () => {
    expect(unexpected(OTHER_TEXTS, checkPublicText, 'ok', 'suspect')).toEqual([]);
  });

  it('російська — щонайменше 95 % заборонено чи позначено, разом — заборона', () => {
    expect(RUSSIAN_TEXTS.length).toBeGreaterThanOrEqual(30);
    const missed = unexpected(RUSSIAN_TEXTS, checkPublicText, 'block', 'suspect');
    expect(missed.length / RUSSIAN_TEXTS.length).toBeLessThanOrEqual(0.05);
    const unblocked = unexpected(RUSSIAN_TEXTS, checkPublicText, 'block');
    // Короткі тексти й тексти з двома маркерами — лише підозра (хибна заборона гірша за пропуск).
    expect(unblocked.length / RUSSIAN_TEXTS.length).toBeLessThanOrEqual(0.8);
    expect(checkPublicText(RUSSIAN_TEXTS.join('\n')).verdict).toBe('block');
  });

  it('одна літера чи слово-маркер — лише підозра, цитата серед української — теж', () => {
    for (const text of ['Ы', 'Почему', 'Чому «почему», а не «зачем»?']) {
      expect(checkPublicText(text).verdict).toBe('suspect');
    }
    expect(checkPublicText('').verdict).toBe('ok');
    expect(checkPublicText('Только сейчас').verdict).toBe('suspect');
    expect(checkPublicText('Почему только сейчас').verdict).toBe('block');
    expect(checkPublicText('Надо мною небо').verdict).toBe('ok');
  });

  it('цитата в лапках не забороняє, але лишається підозрою; незакриті лапки — не цитата', () => {
    for (const text of [
      '«Почему только сейчас»',
      '"Почему только сейчас"',
      '“Почему только сейчас”',
      '‹Почему только сейчас›',
      'Гра\n— Почему только сейчас?\n– Зачем, никогда, потому',
    ]) {
      expect(checkPublicText(text).verdict).toBe('suspect');
    }
    expect(checkPublicText('«Почему только сейчас').verdict).toBe('block');
    expect(checkPublicText('Почему — только сейчас').verdict).toBe('block');
  });

  it('ознака іншої мови знімає заборону', () => {
    expect(checkPublicText('Что это, почему только сейчас, ўсё').verdict).toBe('suspect');
  });

  it('обходи: латинські двійники, наголоси, невидимі знаки', () => {
    expect(checkPublicText('Пoчeму тoлькo сeйчас').verdict).toBe('block');
    expect(checkPublicText('Почему́ то­лько сей​час').verdict).toBe('block');
  });

  it('10 КБ — менш ніж 20 мс', () => {
    const inputs = [
      RUSSIAN_TEXTS.join(' '),
      UKRAINIAN_TEXTS.join(' '),
      'ы',
      "я'",
      'а́',
      'aя',
      'а' + String.fromCodePoint(0x301, 0x316).repeat(5_000),
      '«',
      '"',
      '🐉',
    ].map((text) => text.repeat(Math.ceil(10_240 / text.length)).slice(0, 10_240));
    for (const input of inputs) checkPublicText(input);
    for (const input of inputs) {
      const started = performance.now();
      checkPublicText(input);
      expect(performance.now() - started).toBeLessThan(20);
    }
  });
});
