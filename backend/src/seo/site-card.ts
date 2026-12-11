import { escapeXml, OG_HEIGHT, OG_WIDTH, QB, QB_DEFS, renderPng } from './og-image.js';

/** Сторінки, які найчастіше кидають у чати, — з власною карткою прев'ю. */
export const SITE_CARDS = ['home', 'time', 'newcomers'] as const;
export type SiteCardKind = (typeof SITE_CARDS)[number];

interface SiteCardText {
  /** Заголовок `og:title`. */
  title: string;
  description: string;
  /** Опис картинки (`og:image:alt`). */
  alt: string;
  /** Шлях сторінки (`og:url`). */
  path: string;
  /** Рядки заголовка на картці. */
  head: string[];
  sub: string[];
  chips: string[];
}

/** Тексти карток: лише те, що сайт справді вміє (без обіцянок і цифр). */
export const SITE_CARD_TEXT: Record<SiteCardKind, SiteCardText> = {
  home: {
    title: 'НРІ Асистент — знайди свою партію',
    description:
      'Безкоштовний український сайт настільних рольових ігор: майстер збирає гравців і час, а гравець знаходить гру під свій розклад.',
    alt: 'НРІ Асистент: «Знайди свою партію.» Пошук ігор, спільний час, нагадування в Telegram.',
    path: '/',
    head: ['Знайди свою партію.'],
    sub: ['Безкоштовний пошук настільних рольових ігор', 'для гравців і майстрів'],
    chips: ['Пошук ігор', 'Спільний час', 'Нагадування в Telegram'],
  },
  time: {
    title: 'Спільний час — НРІ Асистент',
    description:
      'Коли всім зручно? Створіть опитування й киньте посилання в чат: кожен позначає свій вільний час, сайт показує, коли збирається вся компанія. Без реєстрації.',
    alt: 'Спільний час: кожен позначає свій вільний час, сайт показує, коли зручно всім.',
    path: '/time',
    head: ['Коли всім зручно?'],
    sub: ['Кожен позначає свій вільний час —', 'сайт показує, коли збирається вся компанія'],
    chips: ['Без реєстрації', 'Безкоштовно'],
  },
  newcomers: {
    title: 'Новачку — НРІ Асистент',
    description:
      'Вперше в настільних рольових іграх? Що це таке, як знайти першу гру і що взяти з собою.',
    alt: 'Новачку: що таке настільні рольові ігри і як знайти першу гру.',
    path: '/newcomers',
    head: ['Вперше в НРІ?'],
    sub: ['Що це таке, як знайти першу гру', 'і що взяти з собою'],
    chips: ['Для новачків', 'Безкоштовно'],
  },
};

/** SVG картки сторінки: той самий стиль, що й у картки гри. */
export function siteCardSvg(kind: SiteCardKind, siteHost: string): string {
  const t = SITE_CARD_TEXT[kind];
  const head = t.head
    .map(
      (l, i) =>
        `<text x="118" y="${236 + i * 92}" font-family="Fixel Display" font-weight="700" font-size="84" fill="${QB.ink}">${escapeXml(l)}</text>`,
    )
    .join('');
  const subY = 236 + (t.head.length - 1) * 92 + 76;
  const sub = t.sub
    .map(
      (l, i) =>
        `<text x="118" y="${subY + i * 46}" font-family="Fixel Text" font-size="36" fill="${QB.inkSoft}">${escapeXml(l)}</text>`,
    )
    .join('');
  let x = 118;
  const chips = t.chips
    .map((c, i) => {
      const w = Math.round(c.length * 15.5 + 44);
      const out = `<rect x="${x}" y="470" width="${w}" height="52" rx="10" fill="${i === 0 ? QB.wax : QB.woodLight}"/><text x="${x + w / 2}" y="505" text-anchor="middle" font-family="Fixel Text" font-weight="600" font-size="28" fill="${QB.cream}">${escapeXml(c)}</text>`;
      x += w + 16;
      return out;
    })
    .join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${OG_WIDTH}" height="${OG_HEIGHT}" viewBox="0 0 ${OG_WIDTH} ${OG_HEIGHT}">
${QB_DEFS}
<rect width="${OG_WIDTH}" height="${OG_HEIGHT}" fill="url(#wood)"/>
<g transform="rotate(-0.8 600 300)">
<rect x="70" y="52" width="1060" height="512" rx="6" fill="#000" opacity=".35" transform="translate(8 10)"/>
<rect x="70" y="52" width="1060" height="512" rx="6" fill="url(#paper)"/>
<rect x="84" y="66" width="1032" height="484" rx="4" fill="none" stroke="${QB.rule}" stroke-width="2"/>
<text x="118" y="116" font-family="Fixel Text" font-weight="600" font-size="28" fill="${QB.wax}">НРІ Асистент</text>
${head}
${sub}
${chips}
</g>
<circle cx="600" cy="62" r="15" fill="#000" opacity=".35" transform="translate(3 4)"/>
<circle cx="600" cy="62" r="15" fill="url(#pin)"/>
<text x="1124" y="606" text-anchor="end" font-family="Fixel Text" font-size="26" fill="${QB.brassLight}">${escapeXml(siteHost)}</text>
</svg>`;
}

/** Готові PNG карток (статичні: залежать лише від адреси сайту) — у пам'яті процесу. */
const cache = new Map<string, Buffer>();
export function siteCardPng(kind: SiteCardKind, siteHost: string): Buffer {
  const key = `${kind}:${siteHost}`;
  let png = cache.get(key);
  if (!png) {
    png = renderPng(siteCardSvg(kind, siteHost));
    cache.set(key, png);
  }
  return png;
}
