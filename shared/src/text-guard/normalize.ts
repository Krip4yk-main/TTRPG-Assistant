/**
 * Зведення ніка до «прочитань» для словника заборон (План 37). Чистий код без стану.
 *
 * Прочитання — рядок без розділювачів, де відомо, чи є межа слова перед кожною літерою і з якої
 * позиції ніка літера взята. Базове прочитання лише зводить регістр, діакритику й
 * українсько-російські різнописи. Підставні (цифри замість літер, чужа абетка) будуються тільки
 * тоді, коли в ніку справді є така підміна, — інакше звичайні слова давали б хибні збіги.
 */

export interface Reading {
  text: string;
  /** starts[i] — перед літерою i межа слова; starts[length] завжди true. */
  starts: boolean[];
  /** soft[i] — межа перед літерою i лише через одну цифру між літерами («Анал1з»). */
  soft: boolean[];
  /** Велика літера всередині вважається межею. */
  camel: boolean;
  /** Проміжок (UTF-16) вихідного ніка, з якого взято літеру i. */
  from: number[];
  to: number[];
  /** Літера i підставлена (цифра або чужа абетка). */
  swapped: boolean[];
  /** Найменша довжина форми, з якою можна збігатися. */
  minLength: number;
  /** Лише ціле слово без меж усередині (прочитання зі стисненими подвоєннями). */
  wholeWordOnly: boolean;
}

/** Найдовший нік, який має сенс перевіряти (схема допускає 32 знаки). */
const MAX_NICK_LENGTH = 128;

/** Знак, який не збігається з жодним правилом (літера без відповідника в іншій абетці). */
const NONE = '\u0000';

type LetterMap = Readonly<Record<string, string>>;

/** «аb вg» → { а: 'b', в: 'g' }: перший знак — звідки, решта — куди. */
const pairs = (list: string): LetterMap =>
  Object.fromEntries(
    list.split(' ').map((pair) => {
      const [from = '', ...to] = [...pair];
      return [from, to.join('')];
    }),
  );

const FOLD: LetterMap = {
  // Кирилиця: українсько-російські різнописи одного звука.
  ...pairs('іи ыи єе эе ґг ѕс јй ѣе'),
  // Латиниця, яку NFKD не розкладає, і малі капітелі.
  ...pairs('ıi łl øo đd ðd ßss æae œoe ꜱs ꜰf ɴn ɪi ʟl ʀr ʙb ɢg ʜh ʏy'),
  ...pairs('ᴀa ᴄc ᴅd ᴇe ᴊj ᴋk ᴍm ᴏo ᴘp ᴛt ᴜu ᴠv ᴡw ᴢz'),
};

/** За виглядом: кирилиця й грека → латиниця. */
const TO_LATIN_LOOK = pairs(
  'аa вb еe кk мm нh оo рp сc тt уy хx иi ԁd һh ԛq ԝw αa βb εe ιi κk νv οo ρp τt υu χx',
);
/** За звуком: кирилиця → латиниця. */
const TO_LATIN_SOUND = pairs('аa бb вv гg дd еe зz иi кk лl мm нn оo пp рr сs тt уu фf хh цc');
/** За виглядом: латиниця → кирилиця; великі B, H, N, R читаються інакше за малі. */
const TO_CYRILLIC_LOOK = pairs(
  'aа bь cс dд eе fф gг hн iи jи kк lл mм nп oо pр rг sс tт uи vв wш xх yу zз',
);
const TO_CYRILLIC_LOOK_UPPER: LetterMap = { ...TO_CYRILLIC_LOOK, ...pairs('Bв Hн Nи Rя Zз') };
/** За звуком: латиниця → кирилиця. */
const TO_CYRILLIC_SOUND = pairs(
  'aа bб cц dд eе fф gг hх iи kк lл mм nн oо pп rр sс tт uу vв xх yи zз',
);

const DIGITS_LATIN = [
  pairs('0o 1i 3e 4a 5s 6g 7t 8b 9g'),
  pairs('0o 1l 3e 4a 5s 6g 7t 8b 9g'),
  pairs('0o 1i 3z 4a 5s 6b 7t 8b 9g'),
] as const;
const DIGITS_CYRILLIC = [
  pairs('0о 1и 3з 4ч 5с 6б 7т 8в 9я'),
  pairs('0о 1и 3е 4а 5с 6б 7т 8в 9д'),
] as const;

const isLatin = (ch: string): boolean => /\p{Script=Latin}/u.test(ch);
const isCyrillic = (ch: string): boolean => /\p{Script=Cyrillic}/u.test(ch);
const isGreek = (ch: string): boolean => /\p{Script=Greek}/u.test(ch);
/** Комбіновані, невидимі й модифікаторні знаки для словника не існують. */
const isIgnored = (ch: string): boolean => /[\p{M}\p{Cf}\p{Lm}]/u.test(ch);

/** Єдиний вигляд форми правила: регістр, діакритика, і/ї/ы/й → и, є/э/ё → е, ґ → г. */
export function fold(value: string): string {
  let result = '';
  for (const ch of value.normalize('NFKD').toLowerCase()) {
    if (!isIgnored(ch) && /[\p{L}\p{N}]/u.test(ch)) result += FOLD[ch] ?? ch;
  }
  return result;
}

type Script = 'latin' | 'cyrillic' | 'greek' | 'other' | 'digit' | 'separator';

interface Cell {
  /** Зведена літера. */
  ch: string;
  /** Літера до зведення (з регістром). */
  raw: string;
  upper: boolean;
  script: Script;
  from: number;
  to: number;
}

function scriptOf(ch: string): Script {
  if (isLatin(ch)) return 'latin';
  if (isCyrillic(ch)) return 'cyrillic';
  if (isGreek(ch)) return 'greek';
  if (/[0-9]/.test(ch)) return 'digit';
  return /\p{L}/u.test(ch) ? 'other' : 'separator';
}

function cellsOf(nick: string): Cell[] {
  const cells: Cell[] = [];
  let to = 0;
  for (const point of nick.slice(0, MAX_NICK_LENGTH)) {
    const from = to;
    to += point.length;
    for (const raw of point.normalize('NFKD')) {
      if (isIgnored(raw)) continue;
      const lower = raw.toLowerCase();
      const script = scriptOf(raw);
      for (const ch of FOLD[lower] ?? lower) {
        cells.push({ ch, raw, upper: lower !== raw, script, from, to });
      }
    }
  }
  return cells;
}

interface Variant {
  /** Переклад літери; без нього зміна абетки — межа слова. */
  letter?: (cell: Cell) => string;
  digits?: LetterMap;
  /** Цифри наприкінці слова — теж літери. */
  trailingDigits?: boolean;
  minLength?: number;
}

const isLetter = (cell: Cell | undefined): boolean =>
  cell !== undefined && cell.script !== 'digit' && cell.script !== 'separator';

function build(cells: readonly Cell[], variant: Variant, camel: boolean): Reading {
  const reading: Reading = {
    text: '',
    starts: [],
    soft: [],
    camel,
    from: [],
    to: [],
    swapped: [],
    minLength: variant.minLength ?? 0,
    wholeWordOnly: false,
  };

  // Чи є далі в цьому ж слові літера: цифри в кінці слова — число, а не підміна.
  const letterAhead = new Array<boolean>(cells.length).fill(false);
  for (let i = cells.length - 2; i >= 0; i--) {
    const next = cells[i + 1]!;
    letterAhead[i] = next.script === 'digit' ? letterAhead[i + 1]! : next.script !== 'separator';
  }

  let boundary = true;
  let soft = false;
  let previous: Cell | null = null;
  cells.forEach((cell, i) => {
    let ch = cell.ch;
    if (cell.script === 'digit') {
      const inWord = letterAhead[i] || (variant.trailingDigits === true && previous !== null);
      ch = (inWord && variant.digits?.[ch]) || '';
    }
    if (cell.script === 'separator' || ch === '') {
      boundary = true;
      // Одна цифра, схожа на літеру, між літерами: чи це межа, вирішує пошук.
      soft = cell.ch in DIGITS_LATIN[0] && isLetter(cells[i - 1]) && isLetter(cells[i + 1]);
      previous = null;
      return;
    }
    if (cell.script !== 'digit') {
      if (variant.letter) ch = variant.letter(cell);
      else if (previous && previous.script !== 'digit' && previous.script !== cell.script) {
        boundary = true;
      }
      if (camel && previous && previous.script !== 'digit' && cell.upper) {
        const next = cells[i + 1];
        const beforeLower = next !== undefined && !next.upper && /\p{Ll}/u.test(next.raw);
        if (!previous.upper || beforeLower) boundary = true;
      }
    }
    reading.text += ch;
    reading.starts.push(boundary);
    reading.soft.push(boundary && soft);
    reading.from.push(cell.from);
    reading.to.push(cell.to);
    reading.swapped.push(ch !== cell.ch);
    boundary = false;
    soft = false;
    previous = cell;
  });
  reading.starts.push(true);
  reading.soft.push(false);
  return reading;
}

const VOWELS = /[aeiouyаеиоуюя]/;

interface SqueezeOptions {
  /** Від скількох повторів. */
  min: number;
  /** Скільки лишити. */
  keep: number;
  only?: RegExp;
  /** Лише в кінці слова. */
  ending?: boolean;
}

/** Стиснути серії однакових літер усередині слова; null — нічого стискати. */
function squeeze(reading: Reading, options: SqueezeOptions): Reading | null {
  const { min, keep, only, ending = false } = options;
  const { text } = reading;
  const result: Reading = {
    ...reading,
    text: '',
    starts: [],
    soft: [],
    from: [],
    to: [],
    swapped: [],
  };
  for (let i = 0; i < text.length;) {
    let end = i + 1;
    while (end < text.length && text[end] === text[i] && !reading.starts[end]) end++;
    const applies =
      end - i >= min && (only?.test(text[i]!) ?? true) && (!ending || reading.starts[end] === true);
    const kept = applies ? keep : end - i;
    for (let k = 0; k < kept; k++) {
      result.text += text[i];
      result.starts.push(reading.starts[i + k]!);
      result.soft.push(reading.soft[i + k]!);
      result.from.push(reading.from[i + k]!);
      result.to.push(reading.to[k === kept - 1 ? end - 1 : i + k]!);
      result.swapped.push(reading.swapped[i + k]!);
    }
    i = end;
  }
  result.starts.push(true);
  result.soft.push(false);
  return result.text === text ? null : result;
}

function variantsOf(cells: readonly Cell[]): Variant[] {
  const has = (script: Script): boolean => cells.some((cell) => cell.script === script);
  const latin = has('latin');
  const cyrillic = has('cyrillic');
  const variants: Variant[] = [{}];

  if (has('digit')) {
    const maps = [...(latin ? DIGITS_LATIN : []), ...(cyrillic ? DIGITS_CYRILLIC : [])];
    for (const digits of maps) {
      variants.push({ digits }, { digits, trailingDigits: true, minLength: 5 });
    }
  }
  // Мала l і велика I виглядають однаково.
  if (cells.some(({ ch }) => ch === 'l')) {
    variants.push({ letter: ({ ch }) => (ch === 'l' ? 'i' : ch), minLength: 5 });
  }
  if (cells.some(({ raw }) => raw === 'I')) {
    // «anaI» — підміна, а «AnaI» може бути ім'ям: короткі форми лише серед малих літер.
    const lowerRest = cells.every(({ upper, raw }) => raw === 'I' || !upper);
    const minLength = lowerRest ? 4 : 5;
    variants.push({ letter: ({ ch, raw }) => (raw === 'I' ? 'l' : ch), minLength });
  }
  if ([latin, cyrillic, has('greek')].filter(Boolean).length > 1) {
    for (const map of [TO_LATIN_LOOK, TO_LATIN_SOUND]) {
      variants.push({
        letter: ({ script, ch }) => (script === 'latin' ? ch : (map[ch] ?? NONE)),
        digits: DIGITS_LATIN[0],
      });
    }
    for (const map of [TO_CYRILLIC_LOOK_UPPER, TO_CYRILLIC_LOOK, TO_CYRILLIC_SOUND]) {
      variants.push({
        letter: ({ script, ch, raw }) =>
          script === 'cyrillic' ? ch : (map[raw] ?? map[ch] ?? NONE),
        digits: DIGITS_CYRILLIC[0],
      });
    }
  }
  return variants;
}

/** Усі прочитання ніка. Їх обмежена кількість (до кількох десятків), довжина — як у ніка. */
export function readingsOf(nick: string): Reading[] {
  const cells = cellsOf(nick);
  const seen = new Set<string>();
  const result: Reading[] = [];
  const add = (reading: Reading | null): void => {
    if (!reading || reading.text === '') return;
    const { text, starts, soft, camel, minLength, wholeWordOnly } = reading;
    const key = [
      text,
      starts.map(Number),
      soft.map(Number),
      camel,
      minLength,
      wholeWordOnly,
    ].join();
    if (seen.has(key)) return;
    seen.add(key);
    result.push(reading);
  };
  for (const variant of variantsOf(cells)) {
    for (const camel of [true, false]) {
      const reading = build(cells, variant, camel);
      add(reading);
      add(squeeze(reading, { min: 3, keep: 1 }));
      add(squeeze(reading, { min: 3, keep: 2 }));
      // Подвоєні голосні стискаємо лише для довгих форм і лише як ціле слово.
      const single = squeeze(reading, { min: 2, keep: 1, only: VOWELS });
      if (single) {
        add({ ...single, minLength: Math.max(5, single.minLength), wholeWordOnly: true });
      }
      // Подвоєна остання літера слова («…nn»).
      const ending = squeeze(reading, { min: 2, keep: 1, ending: true });
      if (ending) add({ ...ending, wholeWordOnly: true });
    }
  }
  return result;
}
