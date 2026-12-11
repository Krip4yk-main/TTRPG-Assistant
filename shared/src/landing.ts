/**
 * Сторінки-добірки ігор для пошуковиків (план кампанії, п. 18): `/games/online`, `/games/newcomers`,
 * `/games/oneshots`, `/games/system/<slug системи>`, `/games/city/<slug міста>`. Кожна — живий
 * список ігор за одним фільтром пошуку й короткий текст.
 */

/** Добірки без параметра — шлях після `/games/`. */
export const LANDING_FIXED = ['online', 'newcomers', 'oneshots'] as const;
export type LandingFixed = (typeof LANDING_FIXED)[number];

export interface LandingCity {
  /** Латиницею за офіційною транслітерацією (постанова КМУ № 55 від 27.01.2010). */
  slug: string;
  /** Як місто пишуть у грі (пошук порівнює без урахування регістру). */
  name: string;
  /** «у Києві», «в Одесі» — для тексту сторінки. */
  where: string;
}

/** Міста з власною сторінкою: обласні центри й інші великі міста, де грають у НРІ. */
export const LANDING_CITIES: readonly LandingCity[] = [
  { slug: 'kyiv', name: 'Київ', where: 'у Києві' },
  { slug: 'lviv', name: 'Львів', where: 'у Львові' },
  { slug: 'kharkiv', name: 'Харків', where: 'у Харкові' },
  { slug: 'dnipro', name: 'Дніпро', where: 'у Дніпрі' },
  { slug: 'odesa', name: 'Одеса', where: 'в Одесі' },
  { slug: 'zaporizhzhia', name: 'Запоріжжя', where: 'у Запоріжжі' },
  { slug: 'vinnytsia', name: 'Вінниця', where: 'у Вінниці' },
  { slug: 'ivano-frankivsk', name: 'Івано-Франківськ', where: 'в Івано-Франківську' },
  { slug: 'ternopil', name: 'Тернопіль', where: 'у Тернополі' },
  { slug: 'lutsk', name: 'Луцьк', where: 'у Луцьку' },
  { slug: 'rivne', name: 'Рівне', where: 'у Рівному' },
  { slug: 'uzhhorod', name: 'Ужгород', where: 'в Ужгороді' },
  { slug: 'chernivtsi', name: 'Чернівці', where: 'у Чернівцях' },
  { slug: 'khmelnytskyi', name: 'Хмельницький', where: 'у Хмельницькому' },
  { slug: 'zhytomyr', name: 'Житомир', where: 'у Житомирі' },
  { slug: 'poltava', name: 'Полтава', where: 'у Полтаві' },
  { slug: 'cherkasy', name: 'Черкаси', where: 'у Черкасах' },
  { slug: 'sumy', name: 'Суми', where: 'у Сумах' },
  { slug: 'chernihiv', name: 'Чернігів', where: 'у Чернігові' },
  { slug: 'mykolaiv', name: 'Миколаїв', where: 'у Миколаєві' },
  { slug: 'kropyvnytskyi', name: 'Кропивницький', where: 'у Кропивницькому' },
  { slug: 'kherson', name: 'Херсон', where: 'у Херсоні' },
  { slug: 'kryvyi-rih', name: 'Кривий Ріг', where: 'у Кривому Розі' },
  { slug: 'bila-tserkva', name: 'Біла Церква', where: 'у Білій Церкві' },
  { slug: 'kamianets-podilskyi', name: 'Кам’янець-Подільський', where: 'у Кам’янці-Подільському' },
  { slug: 'mukachevo', name: 'Мукачево', where: 'у Мукачеві' },
];

/** Місто сторінки за slug; невідоме — `undefined`. */
export const landingCity = (slug: string): LandingCity | undefined =>
  LANDING_CITIES.find((c) => c.slug === slug);

/**
 * Місто сторінки за назвою з гри (регістр і апостроф ’/ʼ/' не важать); для sitemap — щоб
 * не показувати сторінки міст без жодної гри.
 */
export function landingCityByName(name: string): LandingCity | undefined {
  const norm = (s: string) => s.trim().toLowerCase().replace(/['ʼ’]/g, '’');
  const n = norm(name);
  return LANDING_CITIES.find((c) => norm(c.name) === n);
}
