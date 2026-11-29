/** Пошук словника заборон у ніку (План 37, частина А). Правила — у `rules.ts`. */
import { fold, readingsOf, type Reading } from './normalize.js';
import {
  COMPANIONS,
  ENEMY_STEMS,
  NEGATION_JOINERS,
  NEGATIONS_AFTER,
  NEGATIONS_BEFORE,
  NICKNAME_ALLOW,
  NICKNAME_RULES,
  type NicknameCategory,
  type NicknameRule,
} from './rules.js';

export interface NicknameHit {
  category: NicknameCategory;
  level: 'block' | 'suspect';
  match: string;
}

const foldAll = (list: readonly string[]): string[] => [...new Set(list.map(fold))].filter(Boolean);

const FORMS = NICKNAME_RULES.flatMap((rule) =>
  foldAll(rule.forms.split(/\s+/)).map((text) => ({ rule, text })),
);
const SUBJECTS = FORMS.filter(({ rule }) => rule.subject).map(({ text }) => text);
const ALLOW = foldAll(NICKNAME_ALLOW);
const COMPANION_SET = new Set(foldAll(COMPANIONS));
const BEFORE = foldAll(NEGATIONS_BEFORE);
const AFTER = foldAll(NEGATIONS_AFTER);
const JOINERS = ['', ...foldAll(NEGATION_JOINERS)];
const ENEMY = foldAll(ENEMY_STEMS);

/** Найменша довжина кореня в прочитанні з підміною: коротші дають випадкові збіги. */
const MIN_SWAPPED_STEM = 5;
/** Найменша довжина слова, що може складатися з кількох довших частин («pu_tin»). */
const MIN_SPLIT_WORD = 5;
/** Найменша довжина слова, яке шукаємо злитим із супутником. */
const MIN_COMPANION_WORD = 4;
/** Коротші заперечення рахуються лише окремим словом: «ні», «no», «бан». */
const MIN_GLUED_NEGATION = 4;

interface Span {
  start: number;
  end: number;
}

function occurrences(text: string, part: string): Span[] {
  const spans: Span[] = [];
  for (let at = text.indexOf(part); at !== -1; at = text.indexOf(part, at + 1)) {
    spans.push({ start: at, end: at + part.length });
  }
  return spans;
}

const aligned = ({ starts }: Reading, { start, end }: Span): boolean =>
  starts[start] === true && starts[end] === true;

const innerBoundaries = ({ starts }: Reading, { start, end }: Span): number =>
  starts.slice(start + 1, end).filter(Boolean).length;

/** Залишки слова навколо збігу — лише відомі слова-супутники. */
function withCompanions({ text, starts }: Reading, { start, end }: Span): boolean {
  let left = start;
  while (!starts[left]) left--;
  let right = end;
  while (!starts[right]) right++;
  return [text.slice(left, start), text.slice(end, right)].every(
    (rest) => rest === '' || COMPANION_SET.has(rest),
  );
}

function wordMatches(reading: Reading, span: Span): boolean {
  const length = span.end - span.start;
  const inner = innerBoundaries(reading, span);
  if (reading.wholeWordOnly) return inner === 0 && aligned(reading, span);
  // Слово з кількох частин: довге або поділене по одній літері.
  if (aligned(reading, span)) {
    return inner === 0 || length >= MIN_SPLIT_WORD || inner === length - 1;
  }
  return inner === 0 && length >= MIN_COMPANION_WORD && withCompanions(reading, span);
}

function stemMatches(reading: Reading, span: Span, rule: NicknameRule, swapped: number): boolean {
  if (reading.wholeWordOnly) return false;
  if (swapped > 0 && span.end - span.start < MIN_SWAPPED_STEM) return false;
  // Через межу слова — лише коли збіг складають цілі слова: «roman_alfa» не збігається.
  if (innerBoundaries(reading, span) > 0) return aligned(reading, span);
  return rule.edge !== true || reading.starts[span.start] === true;
}

function negated({ text, starts }: Reading, { start, end }: Span): boolean {
  return JOINERS.some((joiner) => {
    const left = start - joiner.length;
    const right = end + joiner.length;
    return (
      (text.slice(0, start).endsWith(joiner) &&
        BEFORE.some(
          (word) =>
            text.slice(0, left).endsWith(word) &&
            (word.length >= MIN_GLUED_NEGATION || starts[left - word.length] === true),
        )) ||
      (text.startsWith(joiner, end) &&
        AFTER.some(
          (word) =>
            text.startsWith(word, right) &&
            (word.length >= MIN_GLUED_NEGATION || starts[right + word.length] === true),
        ))
    );
  });
}

/** Проміжки ніка, які не забороняються: винятки й заперечені назви (у будь-якому прочитанні). */
function allowedIn(reading: Reading): Span[] {
  const { text, from, to } = reading;
  return [
    ...ALLOW.flatMap((part) => occurrences(text, part)),
    ...SUBJECTS.flatMap((form) => occurrences(text, form)).filter((span) => negated(reading, span)),
  ].map(({ start, end }) => ({ start: from[start]!, end: to[end - 1]! }));
}

function hitsIn(reading: Reading, nick: string, allowed: readonly Span[]): NicknameHit[] {
  const { text } = reading;
  const againstEnemy = ENEMY.some((stem) => text.includes(stem));
  const hits: NicknameHit[] = [];
  for (const { rule, text: form } of FORMS) {
    if (form.length < reading.minLength) continue;
    for (const span of occurrences(text, form)) {
      const { start, end } = span;
      const swapped = reading.swapped.slice(start, end).filter(Boolean).length;
      // Коротке слово, у якому майже все підставлено, — випадковість.
      if (form.length < MIN_SWAPPED_STEM && swapped * 2 > form.length) continue;
      const matches =
        rule.kind === 'exact'
          ? start === 0 && end === text.length && !reading.wholeWordOnly
          : rule.kind === 'word'
            ? wordMatches(reading, span)
            : stemMatches(reading, span, rule, swapped);
      if (!matches) continue;
      const from = reading.from[start]!;
      const to = reading.to[end - 1]!;
      if (rule.kind !== 'exact' && allowed.some((ok) => ok.start <= from && ok.end >= to)) continue;
      if (rule.swear && againstEnemy) continue;
      hits.push({
        category: rule.category,
        level: rule.level ?? 'block',
        match: nick.slice(from, to),
      });
    }
  }
  return hits;
}

/** Символіка, яку видно лише в ніку «як є». */
function rawHits(nick: string): NicknameHit[] {
  const hits: NicknameHit[] = [];
  // Число-гасло неонацистів окремим числом, зокрема через розділювачі.
  const slogan = /(?<!\d)14[_.-]?88(?!\d)/.exec(nick);
  if (slogan) hits.push({ category: 'racist', level: 'block', match: slogan[0] });
  // Латинська Z + кирилична «а» окремим словом («Zа …»); «Zахар» не збігається.
  const z = /^Z[аА](?=[_.-]|[А-ЯЁІЇЄҐ][а-яёіїєґ])/u.exec(nick);
  if (z) hits.push({ category: 'propaganda', level: 'block', match: z[0] });
  // Назва загарбницької війни — лише великими: «Сво» може бути будь-чим.
  if (/^СВО[_.\-\d]*$/u.test(nick)) {
    hits.push({ category: 'propaganda', level: 'block', match: nick });
  }
  // Нік із самих Z (рішення власника: поодинока Z не блокується); «zzz» малими — радше сон.
  const letters = nick.replace(/[_.\-\d]/g, '');
  if (/^z{3,}$/i.test(letters)) {
    const level = /^Z+$/.test(letters) ? 'block' : 'suspect';
    hits.push({ category: 'propaganda', level, match: nick });
  }
  return hits;
}

/** Збіги словника в ніку; той самий фрагмент — один раз, заборона важливіша за підозру. */
export function nicknameHits(nick: string): NicknameHit[] {
  const readings = readingsOf(nick);
  const allowed = readings.flatMap(allowedIn);
  const unique = new Map<string, NicknameHit>();
  for (const hit of [...rawHits(nick), ...readings.flatMap((r) => hitsIn(r, nick, allowed))]) {
    const key = `${hit.category}:${hit.match}`;
    if (unique.get(key)?.level !== 'block') unique.set(key, hit);
  }
  return [...unique.values()];
}
