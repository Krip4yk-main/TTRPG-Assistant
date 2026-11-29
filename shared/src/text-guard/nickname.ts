/** Пошук словника заборон у ніку (План 37, частина А). Правила — у `rules.ts`. */
import { fold, readingsOf, type Reading } from './normalize.js';
import {
  COMPANIONS,
  DIGIT_COMPANIONS,
  ENEMY_NAMES,
  NEGATIONS,
  NICKNAME_ALLOW,
  NICKNAME_ALLOW_SPLIT,
  NICKNAME_RULES,
  type NicknameCategory,
  type NicknameRule,
} from './rules.js';

export interface NicknameHit {
  category: NicknameCategory;
  level: 'block' | 'suspect';
  match: string;
}

/** Унікальні зведені слова переліку; довші — першими. */
const foldAll = (list: string | readonly string[]): string[] => {
  const words = typeof list === 'string' ? list.split(/\s+/) : list;
  return [...new Set(words.map(fold))].filter(Boolean).sort((a, b) => b.length - a.length);
};

const FORMS = NICKNAME_RULES.flatMap((rule) => foldAll(rule.forms).map((text) => ({ rule, text })));
const SUBJECTS = FORMS.filter(({ rule }) => rule.subject).map(({ text }) => text);
const SWEARS = FORMS.filter(({ rule }) => rule.swear).map(({ text }) => text);
const ALLOW = foldAll(NICKNAME_ALLOW);
const ALLOW_SPLIT = foldAll(NICKNAME_ALLOW_SPLIT);
const COMPANION_SET = new Set(foldAll(COMPANIONS));
const DIGIT_COMPANION_SET = new Set([...COMPANION_SET, ...foldAll(DIGIT_COMPANIONS)]);

const ANY = foldAll(NEGATIONS.any);
const BEFORE = foldAll(NEGATIONS.before);
const WEAK = foldAll(NEGATIONS.weak);
const AFTER = foldAll(NEGATIONS.after);
const AGENTS = foldAll(NEGATIONS.agents);
const ADJECTIVES = new Set(foldAll(NEGATIONS.adjectives));
const WEAK_PREFIXES = new Set(['', ...foldAll(NEGATIONS.weakPrefixes)]);
const JOINERS = ['', ...foldAll(NEGATIONS.joiners)];
const NEGATORS = foldAll(NEGATIONS.negators);
const PRAISE = foldAll(NEGATIONS.praise);
const REVERSERS = foldAll(NEGATIONS.reversers);
const FRIENDLY = foldAll(NEGATIONS.friendly);
const TAILS = foldAll([
  ...FRIENDLY,
  ...NEGATIONS.tails.split(/\s+/),
  ...NEGATIONS.any.split(/\s+/),
]);

/** Назва ворога (з відмінковим закінченням) упритул перед лайкою або одразу після неї. */
const ENEMY = foldAll(ENEMY_NAMES).join('|');
const JOINER = foldAll(NEGATIONS.joiners).join('|');
const ENEMY_BEFORE = new RegExp(`(?:${ENEMY})\\p{L}{0,3}(?:${JOINER})?$`, 'u');
const ENEMY_AFTER = new RegExp(`^(?:${JOINER})?(?:${ENEMY})`, 'u');

/** Найменша довжина кореня в прочитанні з підміною: коротші дають випадкові збіги. */
const MIN_SWAPPED_STEM = 5;
/** Найменша довжина слова, що може складатися з кількох довших частин («pu_tin»). */
const MIN_SPLIT_WORD = 5;
/** Найменша довжина слова, яке шукаємо злитим із супутником. */
const MIN_COMPANION_WORD = 4;
/** Коротші заперечення рахуються лише окремим словом: «ні», «no», «бан». */
const MIN_GLUED_NEGATION = 4;

/** Збіг разом із проміжком ніка. */
interface Found extends Span {
  rule: NicknameRule;
}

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

/**
 * Край збігу на цифрі між літерами («Анал1з», «sex4you»): це межа лише тоді, коли по той бік цифри —
 * відоме слово, інакше цифра стоїть замість літери довшого слова.
 */
function softEdgesHold({ text, starts, soft }: Reading, { start, end }: Span): boolean {
  if (soft[end]) {
    let right = end + 1;
    while (!starts[right]) right++;
    if (!DIGIT_COMPANION_SET.has(text.slice(end, right))) return false;
  }
  if (soft[start]) {
    let left = start - 1;
    while (!starts[left]) left--;
    if (!DIGIT_COMPANION_SET.has(text.slice(left, start))) return false;
  }
  return true;
}

function wordMatches(reading: Reading, span: Span): boolean {
  const length = span.end - span.start;
  const inner = innerBoundaries(reading, span);
  if (!softEdgesHold(reading, span)) return false;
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

/** Чи стоїть слово окремо (короткі заперечення рахуються лише так: «ні», «no», «бан»). */
const standsAlone = ({ starts }: Reading, start: number, end: number): boolean =>
  starts[start] === true && starts[end] === true;

const endsWithAlone = (reading: Reading, end: number, list: readonly string[]): boolean =>
  list.some(
    (word) => reading.text.endsWith(word, end) && standsAlone(reading, end - word.length, end),
  );

/** Після заперечення нік закінчується або лишаються самі дозволені слова. */
function onlyTails(tail: string): boolean {
  let rest = tail;
  while (rest !== '') {
    const word = TAILS.find((item) => rest.startsWith(item));
    if (word === undefined) return false;
    rest = rest.slice(word.length);
  }
  return true;
}

/** Далі в ніку є слово, що перевертає зміст («…haters», «…за НАТО»). */
function reversed(reading: Reading, from: number): boolean {
  const friendly = FRIENDLY.flatMap((word) => occurrences(reading.text, word));
  return REVERSERS.some((word) =>
    occurrences(reading.text, word).some(
      ({ start, end }) =>
        start >= from &&
        standsAlone(reading, start, end) &&
        !friendly.some((ok) => ok.start <= start && ok.end >= end),
    ),
  );
}

/** Назва держави-агресора заперечена впритул, і решта ніка цього не перевертає. */
function negated(reading: Reading, { start, end }: Span): boolean {
  const { text } = reading;
  const alone = (from: number, to: number): boolean =>
    to - from >= MIN_GLUED_NEGATION || standsAlone(reading, from, to);
  const praised = endsWithAlone(reading, start, PRAISE);
  const adjective = ADJECTIVES.has(text.slice(start, end));
  // «Россия_не…» — не «россияне…».
  const inner = innerBoundaries(reading, { start, end });
  if (inner > 0 && inner < end - start - 1) return false;

  return JOINERS.some((joiner) => {
    if (text.endsWith(joiner, start)) {
      const right = start - joiner.length;
      const found = (
        list: readonly string[],
        accepts: (prefix: string) => boolean = () => true,
      ): boolean =>
        list.some(
          (word) =>
            text.endsWith(word, right) &&
            accepts(text.slice(0, right - word.length)) &&
            alone(right - word.length, right) &&
            !endsWithAlone(reading, right - word.length, NEGATORS),
        );
      if ((found(ANY) || found(BEFORE)) && !reversed(reading, end)) return true;
      const weak = found(WEAK, (prefix) => WEAK_PREFIXES.has(prefix));
      if (weak && onlyTails(text.slice(end))) return true;
    }
    if (!praised && text.startsWith(joiner, end)) {
      const left = end + joiner.length;
      const found = (list: readonly string[], accepts: (tail: number) => boolean): boolean =>
        list.some(
          (word) =>
            text.startsWith(word, left) &&
            alone(left, left + word.length) &&
            accepts(left + word.length),
        );
      return (
        found(ANY, (tail) => !reversed(reading, tail)) ||
        found(adjective ? AFTER : [...AFTER, ...AGENTS], (tail) => onlyTails(text.slice(tail)))
      );
    }
    return false;
  });
}

/** Винятки: звичайні слова без меж усередині та слова, дозволені й розділеними. */
function ordinary(reading: Reading): Span[] {
  const { text, starts, swapped, camel } = reading;
  const whole = camel
    ? ALLOW.flatMap((part) => occurrences(text, part)).filter(
        (span) =>
          innerBoundaries(reading, span) === 0 &&
          !swapped.slice(span.start, span.end).some(Boolean),
      )
    : [];
  const split = ALLOW_SPLIT.flatMap((part) => occurrences(text, part)).filter(
    ({ start }) => starts[start] === true,
  );
  return [...whole, ...split];
}

/** Лайка впритул до назви ворога — вислів проти нього. */
const aimedAtEnemy = (text: string, { start, end }: Span): boolean =>
  ENEMY_BEFORE.test(text.slice(0, start)) || ENEMY_AFTER.test(text.slice(end));

/** Проміжки ніка, які не забороняються: винятки, заперечені назви й лайка на ворога (у будь-якому прочитанні). */
function allowedIn(reading: Reading): Span[] {
  const { text, from, to } = reading;
  return [
    ...ordinary(reading),
    ...SUBJECTS.flatMap((form) => occurrences(text, form)).filter((span) => negated(reading, span)),
    ...SWEARS.flatMap((form) => occurrences(text, form)).filter((span) => aimedAtEnemy(text, span)),
  ].map(({ start, end }) => ({ start: from[start]!, end: to[end - 1]! }));
}

function foundIn(reading: Reading): Found[] {
  const { text } = reading;
  const found: Found[] = [];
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
      if (matches) found.push({ rule, start: reading.from[start]!, end: reading.to[end - 1]! });
    }
  }
  return found;
}

/** Символіка, яку видно лише в ніку «як є». */
function rawHits(nick: string): NicknameHit[] {
  const hits: NicknameHit[] = [];
  // Число-гасло неонацистів окремим числом, зокрема через розділювачі.
  const slogan = /(?<!\d)(?:(?:14[_.-]?88)+|88[_.-]14)(?!\d)/.exec(nick);
  if (slogan) hits.push({ category: 'racist', level: 'block', match: slogan[0] });
  // Латинська Z + кирилична «а» окремим словом («Zа …»); «Zахар» не збігається.
  const z = /^Z[аА](?=[_.-]|[А-ЯЁІЇЄҐ][а-яёіїєґ])/u.exec(nick);
  if (z) hits.push({ category: 'propaganda', level: 'block', match: z[0] });
  // Кирилична «слава» з латинською Z («СлаваZ»); латинське Slava Z — ім'я.
  const glory = /(?<!\p{L})слава[_.-]?[Zz]+(?!\p{L})/iu.exec(nick);
  if (glory) hits.push({ category: 'propaganda', level: 'block', match: glory[0] });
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
  const found = readings.flatMap(foundIn);
  // Винятки потрібні лише тоді, коли щось знайдено: звичайний нік перевіряється швидко.
  const allowed = found.length > 0 ? readings.flatMap(allowedIn) : [];
  const hits = rawHits(nick);
  for (const { rule, start, end } of found) {
    if (rule.kind !== 'exact' && allowed.some((ok) => ok.start <= start && ok.end >= end)) continue;
    hits.push({
      category: rule.category,
      level: rule.level ?? 'block',
      match: nick.slice(start, end),
    });
  }
  const unique = new Map<string, NicknameHit>();
  for (const hit of hits) {
    const key = `${hit.category}:${hit.match}`;
    if (unique.get(key)?.level !== 'block') unique.set(key, hit);
  }
  return [...unique.values()];
}
