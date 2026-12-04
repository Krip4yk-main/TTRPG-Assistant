/**
 * «Розумний» пошук у списках (системи тощо): без регістру й діакритики, слова в будь-якому порядку,
 * одна помилка в слові від 5 літер, одна-дві літери — лише з початку слова, набір на іншій розкладці («вфппук» → «dagger»), латиницею
 * для українських назв («dyke pole» → «Дике Поле») і українські назви відомих систем.
 */

/** Українська розкладка ЙЦУКЕН ↔ QWERTY: та сама клавіша. */
const LAYOUT_CYR = 'йцукенгшщзхїфівапролджєячсмитьбю';
const LAYOUT_LAT = "qwertyuiop[]asdfghjkl;'zxcvbnm,.";

const TRANSLIT: Record<string, string> = {
  а: 'a',
  б: 'b',
  в: 'v',
  г: 'h',
  ґ: 'g',
  д: 'd',
  е: 'e',
  є: 'ie',
  ж: 'zh',
  з: 'z',
  и: 'y',
  і: 'i',
  ї: 'i',
  й: 'i',
  к: 'k',
  л: 'l',
  м: 'm',
  н: 'n',
  о: 'o',
  п: 'p',
  р: 'r',
  с: 's',
  т: 't',
  у: 'u',
  ф: 'f',
  х: 'kh',
  ц: 'ts',
  ч: 'ch',
  ш: 'sh',
  щ: 'shch',
  ь: '',
  ю: 'iu',
  я: 'ia',
};

/** Українські й поширені назви систем (за slug каталогу). */
export const SYSTEM_ALIASES: Readonly<Record<string, readonly string[]>> = {
  'dnd5e-2014': ['днд', 'дnd', 'підземелля і дракони', 'дандж', 'dungeons and dragons'],
  'dnd5e-2024': ['днд', 'підземелля і дракони', 'дандж', 'dungeons and dragons'],
  dnd35: ['днд', 'підземелля і дракони', 'dungeons and dragons'],
  pf2e: ['пасфайндер', 'пазфайндер'],
  pf1e: ['пасфайндер', 'пазфайндер'],
  coc7e: ['поклик ктулху', 'ктулху', 'кок', 'coc'],
  'vtm-v5': ['вампіри маскарад', 'вампір', 'vtm'],
  'cyberpunk-red': ['кіберпанк'],
  'cyberpunk-2020': ['кіберпанк'],
  shadowrun6e: ['шадоуран', 'тіньові перегони'],
  wfrp4e: ['вархаммер', 'вфрп'],
  blades: ['клинки в темряві', 'bitd'],
  'savage-worlds': ['шалені світи'],
  gurps: ['гурпс'],
  fate: ['фейт'],
  daggerheart: ['даґергарт', 'даггерхарт'],
  'dune-2d20': ['дюна', 'пригоди в імперії'],
  vaesen: ['весен', 'ваесен'],
  dragonbane: ['драконова погибель', 'драгонбейн'],
  'mork-borg': ['морк борг'],
  'alien-rpg': ['чужий', 'еліен'],
  'fallout-2d20': ['фолаут', 'фоллаут'],
  'star-wars-ffg': ['зоряні війни'],
  sw5e: ['зоряні війни'],
  'one-ring-2e': ['перстень', 'володар перснів'],
  ironsworn: ['залізна присяга'],
  cairn: ['керн'],
  'delta-green': ['дельта грін'],
  'wrath-glory': ['вархаммер'],
  'mutants-masterminds': ['мутанти і генії'],
};

/** Нижній регістр, без діакритики й апострофів; решта не-літер — пробіли. */
export function normalize(s: string): string {
  return (
    s
      .toLowerCase()
      // Діакритика геть (ö → o; й → и, ї → і — однаково в запиті й назві, тож збігається).
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .replace(/['’ʼ`]/g, '')
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim()
  );
}

const swap = (s: string, from: string, to: string): string =>
  [...s].map((c) => (from.includes(c) ? to[from.indexOf(c)]! : c)).join('');

/** Те саме, набране на іншій розкладці (в обидва боки). */
export function layoutVariants(s: string): string[] {
  return [swap(s, LAYOUT_CYR, LAYOUT_LAT), swap(s, LAYOUT_LAT, LAYOUT_CYR)];
}

export function transliterate(s: string): string {
  return [...s].map((c) => TRANSLIT[c] ?? c).join('');
}

/** Відстань Дамерау–Левенштейна (з перестановкою сусідніх) — для коротких слів. */
function distance(a: string, b: string): number {
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) d[0]![j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        d[i]![j] = Math.min(d[i]![j]!, d[i - 2]![j - 2]! + 1);
      }
    }
  }
  return d[a.length]![b.length]!;
}

/** Слова коротші — лише з початку слова (одна-дві літери всередині слів є майже скрізь). */
const SHORT = 3;
/** Помилку прощаємо в словах від стількох літер (у коротших вона робить усе схожим). */
const TYPO_FROM = 5;

/**
 * Наскільки слово запиту підходить: 3 — початок слова, 2 — усередині тексту, 1 — початок слова з
 * однією помилкою (зайва, пропущена, замінена чи переставлена літера), 0 — ні.
 */
function tokenScore(token: string, h: Haystack): number {
  if (h.words.some((w) => w.startsWith(token))) return 3;
  if (token.length < SHORT) return 0;
  if (h.compact.includes(token)) return 2;
  if (token.length < TYPO_FROM) return 0;
  const n = token.length;
  return h.words.some((w) =>
    [n - 1, n, n + 1].some((len) => len <= w.length && distance(token, w.slice(0, len)) <= 1),
  )
    ? 1
    : 0;
}

type Haystack = { first: string; words: string[]; compact: string };

function haystack(texts: readonly string[]): Haystack {
  const all = texts.flatMap((t) => {
    const n = normalize(t);
    return [n, transliterate(n)];
  });
  const words = all.flatMap((t) => t.split(' ')).filter(Boolean);
  return {
    first: normalize(texts[0] ?? ''),
    words,
    compact: all.map((t) => ' ' + t + ' ' + t.replace(/ /g, '')).join(' '),
  };
}

/** Оцінка одного варіанта набору: 0 — якщо хоч одне слово не підходить. */
function variantScore(v: string, h: Haystack): number {
  const tokens = v.split(' ').filter(Boolean);
  if (!tokens.length) return 0;
  let sum = 0;
  for (const t of tokens) {
    const s = tokenScore(t, h);
    if (!s) {
      // «d&d» → «d d»: разом («dd») — теж збіг, якщо так написано в назві.
      const joined = tokens.join('');
      return joined.length >= 2 && h.compact.includes(' ' + joined) ? 2 : 0;
    }
    sum += s;
  }
  return sum;
}

/**
 * Оцінка запиту для пункту (0 — не підходить). Варіанти набору: як є, транслітом, з іншої
 * розкладки (до нормалізації: «й», «ї» — окремі клавіші). Бонуси: назва дорівнює запиту чи
 * з нього починається — такий пункт стає першим кандидатом для Enter.
 */
function score(query: string, h: Haystack): number {
  const n = normalize(query);
  if (!n) return 1;
  // Набране без пробілів, але з розділовими («d&d», «mork-borg»), — одне слово: «dd», «morkborg».
  const glued = !/\s/.test(query.trim());
  const glue = (v: string) => (glued ? v.replace(/ /g, '') : v);
  const q = glue(n);
  const swapped = layoutVariants(query.toLowerCase()).map((v) => glue(normalize(v)));
  let best = 0;
  for (const v of new Set([q, transliterate(q), ...swapped])) {
    let s = variantScore(v, h);
    if (s && v !== q) s -= 0.5; // збіг лише в іншому варіанті набору — трохи нижче
    best = Math.max(best, s);
  }
  if (!best) return 0;
  if (h.first === q) return best + 20;
  if (h.first.startsWith(q)) return best + 10;
  return best;
}

const cache = new Map<string, Haystack>();

function haystackOf(texts: readonly string[]): Haystack {
  const key = texts.join('\n');
  let h = cache.get(key);
  if (!h) {
    if (cache.size > 2000) cache.clear();
    h = haystack(texts);
    cache.set(key, h);
  }
  return h;
}

/**
 * Оцінювач запиту для пунктів, описаних кількома текстами (перший — назва, далі коди й
 * псевдоніми): 0 — не підходить, більше — краще. Порожній запит — усі по 1.
 */
export function textScorer(query: string): (texts: readonly string[]) => number {
  if (!normalize(query)) return () => 1;
  return (texts) => score(query, haystackOf(texts));
}

/** Предикат запиту (усі слова — у будь-якому порядку). */
export function textMatcher(query: string): (texts: readonly string[]) => boolean {
  const s = textScorer(query);
  return (texts) => s(texts) > 0;
}

/** Додаткові слова пошуку для системи: код і її псевдоніми (для `data-search` пункту). */
export function systemSearchText(slug: string): string {
  return [slug.replace(/-/g, ' '), ...(SYSTEM_ALIASES[slug] ?? [])].join(' | ');
}

export interface SearchableSystem {
  name: string;
  slug: string;
}

/** Предикат для систем: назва, код (slug) і псевдоніми. Порожній запит — усі. */
export function systemMatcher(query: string): (s: SearchableSystem) => boolean {
  const m = textMatcher(query);
  return (s) => m([s.name, ...systemSearchText(s.slug).split(' | ')]);
}
