/**
 * Чи є в тексті те, що Telegram зробить посиланням чи чим кличуть поза сервіс: адреса сайту, пошта,
 * @згадка, #тег, $тикер, /команда, телефон. Такі назви в канал не йдуть: допис — від імені платформи.
 */

/** Без невидимих знаків (`Cf`), повноширинні — звичайними: `ｅvil．com`, `evil<ZWSP>.com`. */
const normalize = (s: string): string =>
  s
    .replace(/\p{Cf}/gu, '')
    .normalize('NFKC')
    .replace(/\p{Cf}/gu, '')
    .replace(/[。｡]/gu, '.')
    .replace(/\s+/g, ' ');

/** Символ перед крапкою домену (літера, цифра, емодзі). */
const LABEL = String.raw`[\p{L}\p{N}\p{M}\p{So}\p{Emoji_Modifier}\p{Extended_Pictographic}_-]`;
/** Не домени: римські числа, `Node.js`, `3.ed` — якщо далі немає шляху, порту чи ще частини. */
const NOT_TLD = String.raw`(?:ii|iii|iv|vii|viii|ix|xi|xii|xiii|js|ed)(?![\p{L}\p{N}\/-]|:\d|\.[\p{L}\p{N}])`;
/** Кириличні домени верхнього рівня (латинські — будь-які дві літери й більше). */
const CYRILLIC_TLD = 'укр|бел|срб|мкд|мон|қаз|бг|ею|рф|рус|ком|орг|онлайн|сайт|дети|москва';

const PATTERNS: readonly RegExp[] = [
  // схема://, mailto:, tel:
  /[a-z][a-z0-9+.-]*:\/\//iu,
  /(?<![\p{L}\p{N}])(?:mailto|tel|tg):\S/iu,
  // домен: «В.О.Р.О.Н.», «5.5», «v2.0» — ні (після крапки немає двох латинських літер)
  new RegExp(String.raw`${LABEL}\.(?!${NOT_TLD})(?:[a-z]{2,}|xn--)`, 'iu'),
  // домени іншими письмами (.中国, .भारत) — не латинка й не кирилиця
  new RegExp(String.raw`${LABEL}\.(?![a-z\p{Script=Cyrillic}])\p{L}[\p{L}\p{M}]`, 'iu'),
  new RegExp(String.raw`${LABEL}\.(?:${CYRILLIC_TLD})(?![\p{L}\p{N}])`, 'iu'),
  /(?<![\d.])\d{1,3}(?:\.\d{1,3}){3}(?![\d.])/u,
  // @згадка (і пошта)
  /@[\p{L}\p{N}_]/u,
  // #тег: хоча б одна літера («Гра #2» — номер)
  /#[\p{N}_]*\p{L}/u,
  // $тикер («$100» — ціна)
  /\$[a-z]{1,8}(?![\p{L}\p{N}])/iu,
  // /команда: не дріб, не «AD&D/OSR»; хоча б одна літера
  /(?<![\p{L}\p{N}_/])\/[0-9_]*[a-z]/iu,
];

const DATES =
  /(?<![\d./+-])(?:(?:0?[1-9]|[12]\d|3[01])([./-])(?:0?[1-9]|1[0-2])\1(?:20)?\d{2}|20\d{2}([./-])(?:0?[1-9]|1[0-2])\2(?:0?[1-9]|[12]\d|3[01]))(?![\d./-])/gu;
/** Від 9 цифр поспіль (з розділювачами) або від 7 із «+». */
const PHONES = [/\d(?:[\s().-]{0,3}\d){8,}/u, /\+[\s(]{0,2}\d(?:[\s().-]{0,3}\d){6,}/u];

export function hasContacts(text: string): boolean {
  const s = normalize(text);
  if (PATTERNS.some((p) => p.test(s))) return true;
  const noDates = s.replace(DATES, '|');
  return PHONES.some((p) => p.test(noDates));
}
