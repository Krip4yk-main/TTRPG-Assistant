/** Пошук словника заборон у ніку (План 37, частина А). Правила — у `rules.ts`. */
import { fold, readingsOf, type Reading } from './normalize.js';
import {
  COMPANIONS,
  DIGIT_COMPANIONS,
  ENEMY_NAMES,
  INCITEMENT,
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

const ADJECTIVES = new Set(foldAll(NEGATIONS.adjectives));
const NOMINATIVES = new Set(foldAll(NEGATIONS.nominatives));
const PREFIXES = foldAll(NEGATIONS.prefixes);
const JOINERS = foldAll(NEGATIONS.joiners);
const THINGS = foldAll(NEGATIONS.things);
const ADJECTIVE_THINGS = [...THINGS, ...foldAll(NEGATIONS.adjectiveThings)];
const TAILS = foldAll(`${NEGATIONS.tails} ${NEGATIONS.friendly}`);
const AGENTS_BEFORE = foldAll(NEGATIONS.agentsBefore);
/** Вислови перед прикметником-назвою та перед рештою назв. */
const CURSES = foldAll(NEGATIONS.curses);
const REFUSALS = foldAll(NEGATIONS.refusals);
const BEFORE_ADJECTIVE = foldAll(`${NEGATIONS.curses} ${NEGATIONS.actions} ${NEGATIONS.weak}`);
const BEFORE = [...BEFORE_ADJECTIVE, ...foldAll(NEGATIONS.insultsBefore)];
const AFTER_ADJECTIVE = foldAll(`${NEGATIONS.curses} ${NEGATIONS.after}`);
const AFTER = [...AFTER_ADJECTIVE, ...foldAll(NEGATIONS.nounsAfter)];
const LINKS = foldAll(INCITEMENT.links);
const GUARDS = foldAll(INCITEMENT.guards);
const HATERS = foldAll(INCITEMENT.enemies);
const ADJECTIVE_GROUPS = foldAll(INCITEMENT.englishAdjectives);
const PEOPLE = foldAll(INCITEMENT.people);

interface IncitementPair {
  first: readonly string[];
  second: readonly string[];
  /** Найменше з’єднувачів між ними. */
  links?: number;
  /** Друге слово закінчує нік. */
  final?: boolean;
  /** Друге слово може бути «прикметник + люди». */
  people?: boolean;
}

/** Пари «що — за чим» для закликів. */
const INCITEMENT_PAIRS: readonly IncitementPair[] = [
  { first: INCITEMENT.beforeDative, second: INCITEMENT.dative },
  { first: INCITEMENT.beforeAccusative, second: INCITEMENT.accusative },
  { first: INCITEMENT.beforeEnglish, second: INCITEMENT.english, people: true },
  { first: INCITEMENT.beforeEnglish, second: INCITEMENT.englishSingular, final: true },
  { first: INCITEMENT.dative, second: INCITEMENT.afterDative },
  { first: INCITEMENT.accusative, second: INCITEMENT.afterAccusative },
  { first: INCITEMENT.nominative, second: INCITEMENT.afterNominative },
  { first: INCITEMENT.english, second: INCITEMENT.afterEnglish, final: true },
  {
    first: `${INCITEMENT.nominative} ${INCITEMENT.accusative} ${INCITEMENT.english}`,
    second: INCITEMENT.afterLink,
    links: 1,
  },
  { first: INCITEMENT.hunted, second: INCITEMENT.hunters },
  { first: INCITEMENT.selfNames, second: INCITEMENT.selfNazi },
].map(({ first, second, ...rest }) => ({
  ...rest,
  first: foldAll(first),
  second: foldAll(second),
}));

/** Скільки слів одного виду може стояти поспіль. */
const MAX_JOINERS = 3;
const MAX_TAILS = 8;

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
  const known = (rest: string): boolean =>
    DIGIT_COMPANION_SET.has(rest) || rest === text.slice(start, end);
  if (soft[end]) {
    let right = end + 1;
    while (!starts[right]) right++;
    if (!known(text.slice(end, right))) return false;
  }
  if (soft[start]) {
    let left = start - 1;
    while (!starts[left]) left--;
    if (!known(text.slice(left, start))) return false;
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

/** Позиції, куди можна дійти від наявних, прочитавши від `min` до `max` слів переліку поспіль. */
function read(
  text: string,
  from: ReadonlySet<number>,
  list: readonly string[],
  [min, max]: readonly [min: number, max: number],
): Set<number> {
  const result = new Set(min === 0 ? from : []);
  let current = from;
  for (let count = 1; count <= max && current.size > 0; count++) {
    const next = new Set<number>();
    for (const at of current) {
      for (const word of list) if (text.startsWith(word, at)) next.add(at + word.length);
    }
    if (count >= min) next.forEach((at) => result.add(at));
    current = next;
  }
  return result;
}

/** Увесь нік — вислів проти держави-агресора, у якому назва стоїть на місці `span`. */
function negated(reading: Reading, span: Span): boolean {
  const { text } = reading;
  const { start, end } = span;
  // «Россия_не…» — не «россияне…».
  const inner = innerBoundaries(reading, span);
  const slogan = THINGS.some((thing) => text.slice(start, end).endsWith(thing));
  if (inner > 0 && inner < end - start - 1 && !slogan) return false;

  const name = text.slice(start, end);
  const adjective = ADJECTIVES.has(name);
  const genitive = !adjective && !NOMINATIVES.has(name) && /[аиую]$/.test(name);
  const opening = read(text, new Set([0]), PREFIXES, [0, 2]);
  const ending = (from: ReadonlySet<number>): boolean =>
    read(text, from, TAILS, [0, MAX_TAILS]).has(text.length);
  const named = read(text, new Set([end]), adjective ? ADJECTIVE_THINGS : THINGS, [0, 1]);

  const before = [...(adjective ? BEFORE_ADJECTIVE : BEFORE), ...(genitive ? AGENTS_BEFORE : [])];
  const link = (from: ReadonlySet<number>): Set<number> =>
    read(text, from, JOINERS, [0, MAX_JOINERS]);
  // Один вислів або два прокляття («гори_в_пеклі_путін»): інші пари перевертають зміст («не_без»).
  const said = read(text, opening, before, [1, 1]);
  const cursed = read(text, link(read(text, opening, CURSES, [1, 1])), CURSES, [1, 1]);
  if (link(new Set([...said, ...cursed])).has(start) && ending(named)) return true;

  if (!opening.has(start)) return false;
  const linked = link(named);
  // «Росія_ні» — але не «росіяни».
  const separate = new Set([...linked].filter((at) => inner === 0 && reading.starts[at] === true));
  if (read(text, separate, REFUSALS, [1, 1]).has(text.length)) return true;
  const first = read(text, linked, adjective ? AFTER_ADJECTIVE : AFTER, [1, 1]);
  return ending(new Set([...first, ...read(text, link(first), CURSES, [1, 1])]));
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

/** Проміжки ніка, які не забороняються: винятки й лайка на ворога; вислів проти нього — увесь нік. */
function allowedIn(reading: Reading): Span[] {
  const { text, from, to } = reading;
  const opposing = SUBJECTS.some((form) =>
    occurrences(text, form).some((span) => negated(reading, span)),
  );
  return [
    ...(opposing ? [{ start: 0, end: text.length }] : []),
    ...ordinary(reading),
    ...SWEARS.flatMap((form) => occurrences(text, form)).filter((span) => aimedAtEnemy(text, span)),
  ].map(({ start, end }) => ({ start: from[start]!, end: to[end - 1]! }));
}

function foundIn(reading: Reading, nick: string): Found[] {
  const { text } = reading;
  const found: Found[] = [];
  for (const { rule, text: form } of FORMS) {
    if (form.length < reading.minLength) continue;
    for (const span of occurrences(text, form)) {
      const { start, end } = span;
      const swapped = reading.swapped.slice(start, end).filter(Boolean).length;
      // Коротке слово, у якому майже все підставлено, — випадковість.
      if (form.length < MIN_SWAPPED_STEM && swapped * 2 > form.length) continue;
      // «х4ч289»: три знаки серед цифр — випадковий набір.
      const digitNear = [reading.from[start]! - 1, reading.to[end - 1]!].some((at) =>
        /[0-9]/.test(nick[at] ?? ''),
      );
      if (swapped > 0 && form.length < MIN_COMPANION_WORD && digitNear) continue;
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

/** Заклики проти груп людей; початок і кінець — на межах слів. */
function incitementIn({ text, starts, from, to, minLength, wholeWordOnly }: Reading): Span[] {
  if (wholeWordOnly || minLength > 0) return [];
  const spans: Span[] = [];
  for (let start = 0; start < text.length; start++) {
    if (!starts[start]) continue;
    const guarded = GUARDS.some(
      (word) =>
        text.endsWith(word, start) && (word.length >= 4 || starts[start - word.length] === true),
    );
    if (guarded) continue;
    const opening = read(text, new Set([start]), PREFIXES, [0, 2]);
    for (const { first, second, links = 0, final = false, people = false } of INCITEMENT_PAIRS) {
      const spoken = read(text, opening, first, [1, 1]);
      // «Чуркіна_Gas…»: перед обов'язковим з'єднувачем група стоїть окремим словом.
      const begun = links === 0 ? spoken : new Set([...spoken].filter((at) => starts[at]));
      if (begun.size === 0) continue;
      const linked = read(text, begun, LINKS, [links, MAX_JOINERS]);
      const seams = new Set([...opening, ...begun, ...read(text, begun, LINKS, [0, MAX_JOINERS])]);
      for (const at of linked) {
        const here = new Set([at]);
        const named = people ? read(text, here, ADJECTIVE_GROUPS, [1, 1]) : new Set<number>();
        for (const end of [
          ...read(text, here, second, [1, 1]),
          ...read(text, named, PEOPLE, [1, 1]),
        ]) {
          if (!starts[end] || (final && end !== text.length)) continue;
          if (HATERS.some((word) => text.startsWith(word, end))) continue;
          // Усі межі всередині — між словами вислову: «Яна_Цист» — не «я нацист».
          const inner = [...starts.keys()].filter((i) => starts[i] && i > start && i < end);
          const spread = inner.length === end - start - 1;
          if (spread || inner.every((i) => (i <= at ? seams.has(i) : named.has(i)))) {
            spans.push({ start: from[start]!, end: to[end - 1]! });
          }
        }
      }
    }
  }
  return spans;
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
  const found = readings.flatMap((reading) => foundIn(reading, nick));
  // Винятки потрібні лише тоді, коли щось знайдено: звичайний нік перевіряється швидко.
  const allowed = found.length > 0 ? readings.flatMap(allowedIn) : [];
  const hits = rawHits(nick);
  for (const { start, end } of readings.flatMap(incitementIn)) {
    hits.push({ category: 'racist', level: 'block', match: nick.slice(start, end) });
  }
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
