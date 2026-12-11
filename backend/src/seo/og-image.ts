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

/** Що написано на картці гри (лише те, що бачить гість на сторінці гри). */
export interface GameCard {
  title: string[];
  facts: string[];
  chips: string[];
}

/** Один рядок без керівних і невидимих символів (зокрема зміни напрямку тексту). */
const clean = (s: string): string =>
  s
    .replace(/\p{Cf}/gu, '')
    .replace(/\p{Cc}/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const XML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};
/** Екранування тексту для SVG: текст майстра не може стати розміткою (а отже й посиланням на файл). */
export const escapeXml = (s: string): string => s.replace(/[&<>"']/g, (c) => XML_ESCAPES[c]!);

/**
 * Розбиття на рядки до `maxChars` символів по словах; більше `maxLines` — останній з «…».
 * Ширину оцінюємо за кількістю символів із запасом (Fixel ≈ 0,55 em на літеру).
 */
export function wrap(text: string, maxChars: number, maxLines: number): string[] {
  const words = clean(text).split(' ').filter(Boolean);
  const lines: string[] = [];
  let cur = '';
  for (const w0 of words) {
    let w = w0;
    while (w.length > maxChars) {
      if (cur) {
        lines.push(cur);
        cur = '';
      }
      lines.push(w.slice(0, maxChars));
      w = w.slice(maxChars);
    }
    const next = cur ? `${cur} ${w}` : w;
    if (next.length <= maxChars) cur = next;
    else {
      lines.push(cur);
      cur = w;
    }
  }
  if (cur) lines.push(cur);
  if (lines.length <= maxLines) return lines;
  const kept = lines.slice(0, maxLines);
  const last = kept[maxLines - 1]!;
  kept[maxLines - 1] = `${last.length >= maxChars ? last.slice(0, maxChars - 1).trimEnd() : last}…`;
  return kept;
}

const TITLE_CHARS = 27;
const FACT_CHARS = 52;

/** Картка гри з публічного виду гри. */
export function gameCard(g: PublicGameDto): GameCard {
  const system = g.system?.name ?? g.systemOther;
  const when = whenLine(g);
  const facts = [
    system ? `Система: ${clean(system)}` : null,
    g.format === 'online' ? 'Онлайн' : `Наживо${g.city ? `, ${clean(g.city)}` : ''}`,
    when,
  ]
    .filter((s): s is string => s !== null)
    .flatMap((s) => wrap(s, FACT_CHARS, 2));
  const chips = [
    g.freeSlots > 0 ? `Вільних місць: ${g.freeSlots} з ${g.maxPlayers}` : 'Місць немає',
    g.experience === 'beginner' ? 'Новачкам' : null,
    g.priceUah ? `${g.priceUah} грн за сесію` : 'Безкоштовно',
  ].filter((s): s is string => s !== null);
  return { title: wrap(g.title, TITLE_CHARS, 2), facts: facts.slice(0, 4), chips };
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

/** Ширина бирки: оцінка за кількістю символів (Fixel SemiBold 28 px ≈ 15,5 px на символ). */
const chipWidth = (s: string): number => Math.round(s.length * 15.5 + 44);

/** SVG картки 1200×630: дерев'яна дошка, приколотий пергамент, підпис сайту внизу. */
export function gameCardSvg(card: GameCard, siteHost: string): string {
  const titleSize = card.title.length > 1 ? 58 : 66;
  const titleY0 = 178;
  const titleStep = titleSize + 8;
  const title = card.title
    .map(
      (l, i) =>
        `<text x="118" y="${titleY0 + i * titleStep}" font-family="Fixel Display" font-weight="700" font-size="${titleSize}" fill="${INK}">${escapeXml(l)}</text>`,
    )
    .join('');
  const factsY0 = titleY0 + (card.title.length - 1) * titleStep + 64;
  const facts = card.facts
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
<rect width="${OG_WIDTH}" height="${OG_HEIGHT}" fill="url(#wood)"/>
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
<text x="76" y="606" font-family="Fixel Text" font-weight="600" font-size="26" fill="${CREAM}">НРІ Асистент</text>
<text x="1124" y="606" text-anchor="end" font-family="Fixel Text" font-size="26" fill="${BRASS_LIGHT}">${escapeXml(siteHost)}</text>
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
