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
  кто нет надо будет этот эти этого этому этом этим этих эту может меня тебя себя её неё всё ещё
  тогда хотя пусть можно тоже говорит думает читать смотреть играть играет сыграть
  понедельник четверг пятницу субботу воскресенье утром вечером ночью опыт опыта персонажей
  приключений любовь пишите ответить своего своём`);

/** Українські слова без і/ї/є/ґ, яких немає в російській. */
const UKRAINIAN_WORDS = words(`
  що щоб якщо дуже треба буде це цей ця цю цього або але теж коли чому хто зараз потім лише дякую
  гра гру гри гравець гравця ми ви також привіт його був якщо хочу немає ще вже чи як та бо`);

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

/** Кириличні слова тексту малими літерами, без наголосів і невидимих знаків. */
function cyrillicWords(text: string): string[] {
  const clean = text
    .normalize('NFC')
    .toLowerCase()
    .replace(/[\p{M}\p{Cf}]/gu, '');
  const result: string[] = [];
  for (const [word] of clean.matchAll(/[\p{L}'’ʼ]+/gu)) {
    if (!/\p{Script=Cyrillic}/u.test(word)) continue;
    result.push(/[a-z]/.test(word) ? word.replace(/[a-z]/g, (ch) => LOOKALIKES[ch] ?? ch) : word);
  }
  return result;
}

interface Evidence {
  total: number;
  /** Слова-маркери з повторами. */
  markers: number;
  distinct: Set<string>;
  /** Решта слів із ы/э/ё/ъ. */
  letters: string[];
  ukrainian: number;
  /** Ознаки білоруської, болгарської, русинської чи іншої кириличної мови. */
  other: boolean;
}

function evidenceOf(list: readonly string[]): Evidence {
  const evidence: Evidence = {
    total: list.length,
    markers: 0,
    distinct: new Set(),
    letters: [],
    ukrainian: 0,
    other: false,
  };
  for (const word of list) {
    if (STRONG_WORDS.has(word) || WEAK_WORDS.has(word)) {
      evidence.markers++;
      evidence.distinct.add(word);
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
    } else if (ukrainianLetters || /['’ʼ]/.test(word) || UKRAINIAN_WORDS.has(word)) {
      evidence.ukrainian++;
    } else if (RUSSIAN_LETTERS.test(word)) {
      evidence.letters.push(word);
    }
  }
  return evidence;
}

const SHORT_TEXT_WORDS = 12;

/** Сильний доказ: кілька різних маркерів, помітна частка тексту, жодної ознаки іншої мови. */
function isStrong({ total, markers, distinct, letters, ukrainian, other }: Evidence): boolean {
  if (other) return false;
  const share = (markers + letters.length) / total;
  if (total <= SHORT_TEXT_WORDS) return ukrainian === 0 && distinct.size >= 2 && share >= 0.25;
  // Довгий текст без жодного українського слова — не українська, навіть із суржиком.
  if (ukrainian === 0) return distinct.size >= 2 && share >= 0.08;
  // Українська з цитатою чи суржик мають помітно більше українських слів.
  if (ukrainian * 4 > markers + letters.length) return false;
  return distinct.size >= 3 && share >= 0.1;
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
  return verdictOf(evidenceOf(cyrillicWords(text)));
}

/** Російська в ніку: однозначне слово цілим словом — заборона, решта — підозра. */
export function nicknameLanguage(nick: string): LanguageResult {
  const list = cyrillicWords(
    nick.replace(/(\p{Ll})(?=\p{Lu})/gu, '$1 ').replace(/[_.\-\p{N}]/gu, ' '),
  );
  const evidence = evidenceOf(list);
  const strong = [...evidence.distinct].filter((word) => STRONG_WORDS.has(word));
  if (strong.length > 0 && !evidence.other && evidence.ukrainian === 0) {
    return { verdict: 'block', matches: strong };
  }
  const { verdict, matches } = verdictOf(evidence);
  return verdict === 'ok' ? { verdict, matches } : { verdict: 'suspect', matches };
}
