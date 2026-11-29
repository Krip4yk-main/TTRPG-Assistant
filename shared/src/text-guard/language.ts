/**
 * Ознаки російської мови (План 37, частина Б).
 *
 * Літер, які є лише в російській, немає (ы, э, ё — і в білоруській, ъ — у болгарській, ы — в
 * русинській), тому доказ — тільки цілі слова, яких немає в українській, білоруській, болгарській,
 * русинській, сербській і македонській. Літери самі дають лише підозру. Латинська транслітерація
 * не перевіряється.
 */

export interface LanguageResult {
  verdict: 'ok' | 'suspect' | 'block';
  /** Слова, що спрацювали (без повторів, не більше `MAX_MATCHES`). */
  matches: string[];
}

const words = (list: string): ReadonlySet<string> => new Set(list.split(/\s+/).filter(Boolean));

/**
 * Однозначні слова: у ніку забороняють цілим словом. Перед додаванням перевірити решту мов:
 * сюди не можна «каждый» (русинська), «игра», «или», «где», «после», «между», «привет», «интересно», «просто».
 */
const STRONG_WORDS = words(`
  что чтобы почему зачем потому поэтому сейчас сегодня теперь здесь только очень если когда
  который которая которое которые которого которой которых которым которому которую которыми
  какой какая какие какое какого каких каким какую никто ничего никогда всегда иногда нельзя
  хорошо плохо спасибо пожалуйста здравствуйте здравствуй извините человек человека мальчик
  девочка девушка девушки женщина женщины мужчина мужчины ребёнок ребенок жизнь жизни друзья
  друзей вообще наверное наверно лучше хуже больше меньше раньше дальше сколько столько несколько
  вместе каждую каждая каждое должен должны должна хочет хотят хочешь
  хотите можешь могут сделать делать делает делаю работает работать нравится понравилось понимаю
  понимает помогите подземелье игрок игроки игроков игрокам ведущий ведущего начинающий
  начинающих приглашаю приглашаем ищу ищем требуется требуются следующий следующая следующие`);

/** Слова, вагомі лише в тексті; у ніку — підозра: короткі, імена чи звичні в суржику. */
const WEAK_WORDS = words(`
  кто нет будет этот эти этого этому этом этим этих эту может меня тебя себя её неё всё ещё
  тогда хотя пусть можно тоже говорит думает читать смотреть играть играет сыграть
  понедельник четверг пятницу субботу воскресенье утром вечером ночью опыт опыта персонажей
  приключений любовь пишите ответить своего своём`);

/** Українські слова без і/ї/є/ґ, яких немає в російській. */
const UKRAINIAN_WORDS = words(`
  що щоб якщо дуже треба буде це цей ця цю цього або але теж коли чому хто зараз потім лише дякую
  гра гру гри гравець гравця ми ви також привіт його був якщо немає ще вже чи як бо
  шо може каже кажуть сказав навчу теж гарно трохи добре пан пані майстер майстра мене була було були бути має маю мають
  можна можеш щось хтось десь усе всього поки`);

/** Закінчення й сполучення, яких російська не має. */
const UKRAINIAN_FORMS = /[аую]вати$|еться$|ння$|[сзц]ьк/;

const BELARUSIAN_WORDS = words(`
  што гэта гэты гэтая каб калі вельмі толькі ёсць няма яго яна яны таксама дзе цяпер гульня
  мяне быць можна гульні`);

const BULGARIAN_WORDS = words(`
  със във това който която което които също защото този тази тези още къде какво няма ще съм сме`);

const RUSYN_WORDS = words(`іщі іщи вшытко вшыткы котрый котры быв быти жебы`);

/** Літери інших кириличних абеток. */
const OTHER_ALPHABET = /[ўқңөүұәһғҳҷӣӯӱӧѫѣљњћђџѓќѕј]/;
const UKRAINIAN_LETTERS = /[іїєґ]/;
const RUSSIAN_LETTERS = /[ыэёъ]/;
/** Ъ не перед йотованою — болгарська. */
const BULGARIAN_HARD_SIGN = /ъ(?![еёюя])/;

/** Латинські двійники кириличних літер у мішаному слові. */
const LOOKALIKES: Readonly<Record<string, string>> = {
  a: 'а',
  c: 'с',
  e: 'е',
  i: 'і',
  k: 'к',
  m: 'м',
  o: 'о',
  p: 'р',
  t: 'т',
  x: 'х',
  y: 'у',
};

const MAX_MATCHES = 20;

interface Word {
  text: string;
  cyrillic: boolean;
  /** У лапках: цитата чи репліка. */
  quoted: boolean;
}

/** Пари лапок; відкриті без закритих — не цитата. */
const QUOTES: Readonly<Record<string, string>> = {
  '«': '»',
  '‹': '›',
  '“': '”',
  '„': '“',
  '"': '"',
};

/** Репліки: рядки, що починаються з тире. */
function dialogueRanges(text: string): { start: number; end: number }[] {
  return [...text.matchAll(/^[ \t]*[—–-][ \t].*$/gmu)].map(({ 0: line, index }) => ({
    start: index,
    end: index + line.length,
  }));
}

/** Чи належить позиція проміжку; позиції питають за зростанням, тому разом це лінійно. */
function within(ranges: readonly { start: number; end: number }[]): (at: number) => boolean {
  let current = 0;
  return (at) => {
    while (current < ranges.length && ranges[current]!.end < at) current++;
    return current < ranges.length && ranges[current]!.start < at;
  };
}

/** Проміжки тексту в лапках. Лінійно: марний пошук закритої лапки не повторюється. */
function quotedRanges(text: string): { start: number; end: number }[] {
  const ranges: { start: number; end: number }[] = [];
  const unpaired = new Set<string>();
  for (let i = 0; i < text.length; i++) {
    const open = text[i]!;
    const close = QUOTES[open];
    if (close === undefined || unpaired.has(open)) continue;
    let end = text.indexOf(close, i + 1);
    if (end === -1 && open === '„') end = text.indexOf('”', i + 1);
    if (end === -1) {
      unpaired.add(open);
      continue;
    }
    ranges.push({ start: i, end });
    i = end;
  }
  return ranges;
}

/** Слова тексту малими літерами, без наголосів і невидимих знаків. */
function wordsOf(text: string): Word[] {
  const clean = text
    // Довгі серії комбінованих знаків NFC обробляє за квадратичний час.
    .replace(/(\p{M}{2})\p{M}+/gu, '$1')
    .normalize('NFC')
    .toLowerCase()
    .replace(/[\p{M}\p{Cf}]/gu, '');
  const inQuotes = within(quotedRanges(clean));
  const inDialogue = within(dialogueRanges(clean));
  const result: Word[] = [];
  for (const { 0: word, index } of clean.matchAll(/[\p{L}'’ʼ]+/gu)) {
    const quoted = [inQuotes(index), inDialogue(index)].some(Boolean);
    const cyrillic = /\p{Script=Cyrillic}/u.test(word);
    const mixed = cyrillic && /[a-z]/.test(word);
    result.push({
      text: mixed ? word.replace(/[a-z]/g, (ch) => LOOKALIKES[ch] ?? ch) : word,
      cyrillic,
      quoted,
    });
  }
  return result;
}

interface Evidence {
  /** Усі слова, зокрема латиницею, і лише кириличні. */
  total: number;
  cyrillic: number;
  /** Слова-маркери поза лапками, з повторами. */
  markers: number;
  /** Різні маркери: усі та поза лапками. */
  distinct: Set<string>;
  unquoted: Set<string>;
  /** Решта слів із ы/э/ё/ъ: усі та скільки поза лапками. */
  letters: Set<string>;
  unquotedLetters: number;
  ukrainian: number;
  /** Ознаки білоруської, болгарської, русинської чи іншої кириличної мови. */
  other: boolean;
}

function evidenceOf(list: readonly Word[]): Evidence {
  const evidence: Evidence = {
    total: list.length,
    cyrillic: list.filter((word) => word.cyrillic).length,
    markers: 0,
    distinct: new Set(),
    unquoted: new Set(),
    letters: new Set(),
    unquotedLetters: 0,
    ukrainian: 0,
    other: false,
  };
  for (const { text: word, cyrillic, quoted } of list) {
    if (!cyrillic) continue;
    if (STRONG_WORDS.has(word) || WEAK_WORDS.has(word)) {
      evidence.distinct.add(word);
      if (!quoted) {
        evidence.markers++;
        evidence.unquoted.add(word);
      }
      continue;
    }
    const ukrainianLetters = UKRAINIAN_LETTERS.test(word);
    if (
      OTHER_ALPHABET.test(word) ||
      BULGARIAN_HARD_SIGN.test(word) ||
      (ukrainianLetters && RUSSIAN_LETTERS.test(word)) ||
      BELARUSIAN_WORDS.has(word) ||
      BULGARIAN_WORDS.has(word) ||
      RUSYN_WORDS.has(word)
    ) {
      evidence.other = true;
    } else if (
      ukrainianLetters ||
      /['’ʼ]/.test(word) ||
      UKRAINIAN_WORDS.has(word) ||
      UKRAINIAN_FORMS.test(word)
    ) {
      evidence.ukrainian++;
    } else if (RUSSIAN_LETTERS.test(word)) {
      evidence.letters.add(word);
      if (!quoted) evidence.unquotedLetters++;
    }
  }
  return evidence;
}

const SHORT_TEXT_WORDS = 12;

/**
 * Сильний доказ: щонайменше три різні маркери поза лапками (два з них однозначні), помітна частка
 * всіх слів і жодної ознаки іншої мови. Решта — лише підозра: хибна заборона гірша за пропуск.
 */
function isStrong(evidence: Evidence): boolean {
  const { total, cyrillic, markers, unquoted, unquotedLetters, ukrainian, other } = evidence;
  const strong = [...unquoted].filter((word) => STRONG_WORDS.has(word)).length;
  // Вкраплення в текст латиницею — не російський текст.
  if (cyrillic * 2 < total || other || unquoted.size < 3 || strong < 2) return false;
  const russian = markers + unquotedLetters;
  if (total <= SHORT_TEXT_WORDS) return ukrainian === 0 && russian / total >= 0.25;
  // Українська з цитатою чи суржик мають помітно більше українських слів.
  return ukrainian * 4 <= russian && russian / total >= 0.1;
}

function verdictOf(evidence: Evidence): LanguageResult {
  const { distinct, letters, other } = evidence;
  const matches = [...new Set([...distinct, ...letters])].slice(0, MAX_MATCHES);
  if (isStrong(evidence)) return { verdict: 'block', matches };
  // В іншій мові окремі літери й один схожий маркер звичайні.
  const suspect = other ? distinct.size >= 2 : matches.length > 0;
  return suspect ? { verdict: 'suspect', matches } : { verdict: 'ok', matches: [] };
}

/** Російська в публічному тексті. Лінійний час. */
export function textLanguage(text: string): LanguageResult {
  return verdictOf(evidenceOf(wordsOf(text)));
}

/** Російська в ніку: однозначне слово цілим словом — заборона, решта — підозра. */
export function nicknameLanguage(nick: string): LanguageResult {
  const list = wordsOf(nick.replace(/(\p{Ll})(?=\p{Lu})/gu, '$1 ').replace(/[_.\-\p{N}]/gu, ' '));
  const evidence = evidenceOf(list);
  const strong = [...evidence.distinct].filter((word) => STRONG_WORDS.has(word));
  if (strong.length > 0 && !evidence.other && evidence.ukrainian === 0) {
    return { verdict: 'block', matches: strong };
  }
  const { verdict, matches } = verdictOf(evidence);
  return verdict === 'ok' ? { verdict, matches } : { verdict: 'suspect', matches };
}
