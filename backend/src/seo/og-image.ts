import { fileURLToPath } from 'node:url';
import { Resvg } from '@resvg/resvg-js';
import type { PublicGameDto } from '@nri/shared';
import { whenLine } from '../telegram-channel/channel-post.js';

/** Розмір прев'ю посилання (Open Graph / Telegram / Viber / Facebook). */
export const OG_WIDTH = 1200;
export const OG_HEIGHT = 630;

/** Шрифт Fixel (MacPaw, OFL-1.1, backend/assets/fonts/OFL.txt) — той самий, що й на сайті. */
const FONT_DIR = fileURLToPath(new URL('../../assets/fonts/', import.meta.url));
const FONT_FILES = ['FixelDisplay-Bold.ttf', 'FixelText-Regular.ttf', 'FixelText-SemiBold.ttf'].map(
  (f) => FONT_DIR + f,
);

/** Що написано на картці гри (лише те, що бачить гість на сторінці гри); рядки розбиває малюнок. */
export interface GameCard {
  title: string;
  facts: string[];
  chips: string[];
}

/**
 * Символи, яких XML не дозволяє (керівні, сурогати поодинці, U+FFFE/U+FFFF): resvg на них падає,
 * тож їх прибираємо з будь-якого тексту.
 */
const NON_XML = /[^\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu;

/** Один рядок без керівних і невидимих символів (зокрема зміни напрямку тексту). */
export const clean = (s: string): string =>
  s
    .replace(/\p{Cf}/gu, '')
    .replace(/\p{Cc}/gu, ' ')
    .replace(NON_XML, '')
    .replace(/\s+/g, ' ')
    .trim();

const XML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};
/**
 * Екранування тексту для SVG: текст майстра не може стати розміткою (а отже й посиланням на файл);
 * недопустимі для XML символи прибираються.
 */
export const escapeXml = (s: string): string =>
  s.replace(NON_XML, '').replace(/[&<>"']/g, (c) => XML_ESCAPES[c]!);

/** Шрифт тексту на картинці: Fixel Display Bold — заголовки, Fixel Text — решта. */
export interface Font {
  family: 'Fixel Display' | 'Fixel Text';
  weight: 400 | 600 | 700;
  size: number;
}

const widths = new Map<string, number>();
/**
 * Ширина тексту в пікселях — справжнім шрифтом (resvg малює текст і повертає рамку), з кешем.
 * Порожній текст — 0.
 */
export function textWidth(text: string, font: Font): number {
  if (!text.trim()) return 0;
  const key = `${font.family}|${font.weight}|${font.size}|${text}`;
  let w = widths.get(key);
  if (w === undefined) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="8000" height="${font.size * 2}"><text x="0" y="${font.size * 1.5}" font-family="${font.family}" font-weight="${font.weight}" font-size="${font.size}">${escapeXml(text)}</text></svg>`;
    const box = new Resvg(svg, {
      font: { fontFiles: FONT_FILES, loadSystemFonts: false },
    }).innerBBox();
    w = box ? Math.ceil(box.width) : 0;
    // Найстаріший запис іде першим (Map пам'ятає порядок додавання): кеш не скидається весь.
    if (widths.size >= 5000) widths.delete(widths.keys().next().value!);
    widths.set(key, w);
  }
  return w;
}

/** Найдовший початок `s`, що вміщається в `maxPx` (хоча б один символ). */
function fitPrefix(s: string, maxPx: number, font: Font, suffix = ''): string {
  let lo = 1;
  let hi = s.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (textWidth(s.slice(0, mid).trimEnd() + suffix, font) <= maxPx) lo = mid;
    else hi = mid - 1;
  }
  return s.slice(0, lo).trimEnd();
}

/**
 * Розбиття на рядки шириною до `maxPx` по словах; слово, довше за рядок, ріжеться; більше
 * `maxLines` рядків — останній обрізається з «…».
 */
export function fitLines(text: string, maxPx: number, font: Font, maxLines: number): string[] {
  const lines: string[] = [];
  let cur = '';
  for (const word of clean(text).split(' ').filter(Boolean)) {
    const next = cur ? `${cur} ${word}` : word;
    if (textWidth(next, font) <= maxPx) {
      cur = next;
      continue;
    }
    if (cur) lines.push(cur);
    let w = word;
    while (w && maxPx > 0 && textWidth(w, font) > maxPx) {
      const head = fitPrefix(w, maxPx, font);
      lines.push(head);
      w = w.slice(head.length);
    }
    cur = w;
  }
  if (cur) lines.push(cur);
  if (lines.length <= maxLines) return lines;
  const kept = lines.slice(0, maxLines);
  const last = kept[maxLines - 1]!;
  kept[maxLines - 1] = `${fitPrefix(last, maxPx, font, '…')}…`;
  return kept;
}

/** Картка гри з публічного виду гри. */
export function gameCard(g: PublicGameDto): GameCard {
  const system = g.system?.name ?? g.systemOther;
  const facts = [
    system ? `Система: ${clean(system)}` : null,
    g.format === 'online' ? 'Онлайн' : `Наживо${g.city ? `, ${clean(g.city)}` : ''}`,
    whenLine(g),
  ].filter((s): s is string => s !== null);
  const chips = [
    g.freeSlots > 0 ? `Вільних місць: ${g.freeSlots} з ${g.maxPlayers}` : 'Місць немає',
    g.experience === 'beginner' ? 'Новачкам' : null,
    g.priceUah ? `${g.priceUah} грн за сесію` : 'Безкоштовно',
  ].filter((s): s is string => s !== null);
  return { title: clean(g.title), facts, chips };
}

// Палітра дизайну «Дошка оголошень» (frontend/.../quest-board.less).
export const QB = {
  wood: '#2a1b10',
  woodLight: '#3a2616',
  woodDark: '#1e130b',
  parchment: '#eadfc4',
  parchmentLight: '#f3ebd6',
  ink: '#2b1e14',
  inkSoft: '#4a3725',
  rule: '#b9a47a',
  brass: '#c9a227',
  brassLight: '#e8c766',
  wax: '#8e1f1a',
  cream: '#f3e3b5',
} as const;
const {
  wood: WOOD,
  woodLight: WOOD_LIGHT,
  woodDark: WOOD_DARK,
  parchment: PARCHMENT,
  parchmentLight: PARCHMENT_LIGHT,
  ink: INK,
  inkSoft: INK_SOFT,
  rule: RULE,
  brass: BRASS,
  brassLight: BRASS_LIGHT,
  wax: WAX,
  cream: CREAM,
} = QB;

/** Спільні `<defs>`: тло-дерево, пергамент, латунна шпилька. */
export const QB_DEFS = `<defs>
<radialGradient id="wood" cx="50%" cy="0%" r="120%"><stop offset="0" stop-color="${WOOD_LIGHT}"/><stop offset=".55" stop-color="${WOOD}"/><stop offset="1" stop-color="${WOOD_DARK}"/></radialGradient>
<linearGradient id="paper" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${PARCHMENT_LIGHT}"/><stop offset="1" stop-color="${PARCHMENT}"/></linearGradient>
<radialGradient id="pin" cx="40%" cy="35%" r="65%"><stop offset="0" stop-color="${BRASS_LIGHT}"/><stop offset="1" stop-color="${BRASS}"/></radialGradient>
</defs>`;

const CHIP_FONT: Font = { family: 'Fixel Text', weight: 600, size: 28 };
/** Ширина бирки 28 px: текст і поля по 22 px. */
export const chipWidth = (s: string): number => textWidth(s, CHIP_FONT) + 44;
/** Ширина тексту картки прев'ю (від x=118 до рамки). */
const OG_TEXT_PX = 960;

/** SVG картки 1200×630: дерев'яна дошка, приколотий пергамент, підпис сайту внизу. */
/** Обкладинка гри для фону (тип і base64). */
export interface CoverData {
  mime: string;
  base64: string;
}

/** Затемнення обкладинки: світлий надпис поверх будь-якої картинки лишається читабельним. */
const COVER_SHADE = 0.62;

/**
 * Тло картки: дерев'яна дошка або обкладинка гри на всю площу (обрізана під формат) під темною
 * вуаллю. Текст оголошення лежить на непрозорому папірці, тож від обкладинки не залежить.
 */
export function backdrop(w: number, h: number, cover?: CoverData | null): string {
  const wood = `<rect width="${w}" height="${h}" fill="url(#wood)"/>`;
  if (!cover) return wood;
  return `${wood}<image href="data:${cover.mime};base64,${cover.base64}" x="0" y="0" width="${w}" height="${h}" preserveAspectRatio="xMidYMid slice"/><rect width="${w}" height="${h}" fill="${WOOD_DARK}" opacity="${COVER_SHADE}"/>`;
}

/** Обведення світлого надпису поверх обкладинки (над деревом — без нього). */
export const halo = (cover?: CoverData | null): string =>
  cover
    ? ` stroke="${WOOD_DARK}" stroke-width="6" stroke-linejoin="round" paint-order="stroke"`
    : '';

export function gameCardSvg(card: GameCard, siteHost: string, cover?: CoverData | null): string {
  const big: Font = { family: 'Fixel Display', weight: 700, size: 66 };
  const oneLine = fitLines(card.title, OG_TEXT_PX, big, 1);
  const titleFont: Font = oneLine[0] === card.title ? big : { ...big, size: 58 };
  const titleLines =
    oneLine[0] === card.title ? oneLine : fitLines(card.title, OG_TEXT_PX, titleFont, 2);
  const titleSize = titleFont.size;
  const titleY0 = 178;
  const titleStep = titleSize + 8;
  const factFont: Font = { family: 'Fixel Text', weight: 400, size: 31 };
  const factLines = card.facts.flatMap((f) => fitLines(f, OG_TEXT_PX, factFont, 2)).slice(0, 4);
  const title = titleLines
    .map(
      (l, i) =>
        `<text x="118" y="${titleY0 + i * titleStep}" font-family="Fixel Display" font-weight="700" font-size="${titleSize}" fill="${INK}">${escapeXml(l)}</text>`,
    )
    .join('');
  const factsY0 = titleY0 + (titleLines.length - 1) * titleStep + 64;
  const facts = factLines
    .map(
      (l, i) =>
        `<text x="118" y="${factsY0 + i * 42}" font-family="Fixel Text" font-size="31" fill="${INK_SOFT}">${escapeXml(l)}</text>`,
    )
    .join('');
  let x = 118;
  const chips = card.chips
    .map((c, i) => {
      const w = chipWidth(c);
      const fill = i === 0 ? WAX : WOOD_LIGHT;
      const out = `<rect x="${x}" y="470" width="${w}" height="52" rx="10" fill="${fill}"/><text x="${x + w / 2}" y="505" text-anchor="middle" font-family="Fixel Text" font-weight="600" font-size="28" fill="${CREAM}">${escapeXml(c)}</text>`;
      x += w + 16;
      return out;
    })
    .join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${OG_WIDTH}" height="${OG_HEIGHT}" viewBox="0 0 ${OG_WIDTH} ${OG_HEIGHT}">
${QB_DEFS}
${backdrop(OG_WIDTH, OG_HEIGHT, cover)}
<g transform="rotate(-0.8 600 300)">
<rect x="70" y="52" width="1060" height="512" rx="6" fill="#000" opacity=".35" transform="translate(8 10)"/>
<rect x="70" y="52" width="1060" height="512" rx="6" fill="url(#paper)"/>
<rect x="84" y="66" width="1032" height="484" rx="4" fill="none" stroke="${RULE}" stroke-width="2"/>
<text x="118" y="106" font-family="Fixel Text" font-weight="600" font-size="26" fill="${WAX}">Набір гравців</text>
${title}
${facts}
${chips}
</g>
<circle cx="600" cy="62" r="15" fill="#000" opacity=".35" transform="translate(3 4)"/>
<circle cx="600" cy="62" r="15" fill="url(#pin)"/>
<text x="76" y="606" font-family="Fixel Text" font-weight="600" font-size="26" fill="${CREAM}"${halo(cover)}>НРІ Асистент</text>
<text x="1124" y="606" text-anchor="end" font-family="Fixel Text" font-size="26" fill="${BRASS_LIGHT}"${halo(cover)}>${escapeXml(siteHost)}</text>
</svg>`;
}

/** PNG із SVG: лише вбудовані шрифти, без системних і без завантаження файлів чи мережі. */
export function renderPng(svg: string): Buffer {
  const r = new Resvg(svg, {
    font: { fontFiles: FONT_FILES, loadSystemFonts: false, defaultFontFamily: 'Fixel Text' },
    fitTo: { mode: 'original' },
  });
  return r.render().asPng();
}
