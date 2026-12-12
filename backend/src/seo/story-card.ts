import {
  backdrop,
  type CoverData,
  escapeXml,
  halo,
  fitLines,
  type Font,
  type GameCard,
  QB,
  QB_DEFS,
  textWidth,
} from './og-image.js';

/** Картинка гри для сторіз (Instagram, Telegram, Facebook): вертикаль 9:16. */
export const STORY_WIDTH = 1080;
export const STORY_HEIGHT = 1920;
/** «Гра тижня» для каналу й стрічки Instagram: портрет 4:5, як картинка добірки. */
export const WEEK_GAME_HEIGHT = 1350;

/** Розмітка дошки: висота, заголовок над папірцем і де він починається. */
interface BoardLayout {
  height: number;
  heading: string;
  sub: string;
  /** Базова лінія заголовка й верх папірця. */
  headingY: number;
  top: number;
  /** Відступ підпису від низу. */
  footer: number;
  /** Найбільше рядків фактів на папірці. */
  maxFacts: number;
}

const STORY: BoardLayout = {
  height: STORY_HEIGHT,
  heading: 'Шукаю гравців',
  sub: 'настільна рольова гра',
  headingY: 330,
  top: 470,
  footer: 330,
  maxFacts: 6,
};

const WEEK_GAME: BoardLayout = {
  height: WEEK_GAME_HEIGHT,
  heading: 'Гра тижня',
  sub: 'настільна рольова гра',
  headingY: 150,
  top: 250,
  footer: 130,
  maxFacts: 3,
};

/**
 * SVG сторіз гри: той самий вміст, що й у картки прев'ю (назва, система, місце, час, бирки), але
 * великим планом на вертикальній дошці. Верх і низ лишаються вільними під інтерфейс сторіз
 * (≈250 px зверху й знизу), тож важливе — посередині.
 */
export function gameStorySvg(
  card: GameCard,
  siteHost: string,
  gamePath: string,
  cover?: CoverData | null,
): string {
  return gameBoardSvg(card, siteHost, gamePath, STORY, cover);
}

/** «Гра тижня» (1080×1350) для каналу й Instagram: та сама дошка, що й сторіз, нижча. */
export function weekGameSvg(
  card: GameCard,
  siteHost: string,
  gamePath: string,
  cover?: CoverData | null,
): string {
  return gameBoardSvg(card, siteHost, gamePath, WEEK_GAME, cover);
}

function gameBoardSvg(
  card: GameCard,
  siteHost: string,
  gamePath: string,
  L: BoardLayout,
  cover?: CoverData | null,
): string {
  const noteX = 90;
  const noteW = STORY_WIDTH - noteX * 2;
  const textPx = noteW - 120;
  // Заголовок: великим, якщо вміщається у два рядки, інакше трохи меншим — до чотирьох.
  const big: Font = { family: 'Fixel Display', weight: 700, size: 88 };
  const bigLines = fitLines(card.title, textPx, big, 3);
  const titleFont: Font = bigLines.length <= 2 ? big : { ...big, size: 72 };
  const title = bigLines.length <= 2 ? bigLines : fitLines(card.title, textPx, titleFont, 4);
  const titleSize = titleFont.size;
  const titleStep = titleSize + 12;
  const body: Font = { family: 'Fixel Text', weight: 400, size: 38 };
  const chip: Font = { family: 'Fixel Text', weight: 600, size: 36 };
  const top = L.top;
  const titleY0 = top + 140;
  const titleSvg = title
    .map(
      (l, i) =>
        `<text x="${noteX + 60}" y="${titleY0 + i * titleStep}" font-family="Fixel Display" font-weight="700" font-size="${titleSize}" fill="${QB.ink}">${escapeXml(l)}</text>`,
    )
    .join('');
  const factsY0 = titleY0 + (title.length - 1) * titleStep + 96;
  const facts = card.facts
    .flatMap((f) => fitLines(f, textPx, body, 2))
    .slice(0, L.maxFacts)
    .map(
      (l, i) =>
        `<text x="${noteX + 60}" y="${factsY0 + i * 54}" font-family="Fixel Text" font-size="38" fill="${QB.inkSoft}">${escapeXml(l)}</text>`,
    );
  const chipsY = factsY0 + facts.length * 54 + 40;
  // Бирки рядками зліва направо; не вміщається — з нового рядка.
  const maxX = noteX + noteW - 60;
  let x = noteX + 60;
  let row = 0;
  const chips = card.chips
    .map((c, i) => {
      const w = textWidth(c, chip) + 52;
      if (x + w > maxX && x > noteX + 60) {
        x = noteX + 60;
        row += 1;
      }
      const y = chipsY + row * 82;
      const out = `<rect x="${x}" y="${y}" width="${w}" height="64" rx="12" fill="${i === 0 ? QB.wax : QB.woodLight}"/><text x="${x + w / 2}" y="${y + 44}" text-anchor="middle" font-family="Fixel Text" font-weight="600" font-size="36" fill="${QB.cream}">${escapeXml(c)}</text>`;
      x += w + 18;
      return out;
    })
    .join('');
  const noteH = chipsY + (row + 1) * 82 + 50 - top;
  // Папірець посередині між заголовком і підписом унизу (не вище за `top`).
  const H = L.height;
  const dy = Math.max(0, Math.round((H - noteH) / 2 - 30 - top));
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${STORY_WIDTH}" height="${H}" viewBox="0 0 ${STORY_WIDTH} ${H}">
${QB_DEFS}
${backdrop(STORY_WIDTH, H, cover)}
<text x="${STORY_WIDTH / 2}" y="${L.headingY}" text-anchor="middle" font-family="Fixel Display" font-weight="700" font-size="64" fill="${QB.cream}"${halo(cover)}>${escapeXml(L.heading)}</text>
<text x="${STORY_WIDTH / 2}" y="${L.headingY + 65}" text-anchor="middle" font-family="Fixel Text" font-size="36" fill="${QB.brassLight}"${halo(cover)}>${escapeXml(L.sub)}</text>
<g transform="translate(0 ${dy})">
<g transform="rotate(-1 ${STORY_WIDTH / 2} ${top + noteH / 2})">
<rect x="${noteX + 10}" y="${top + 14}" width="${noteW}" height="${noteH}" rx="8" fill="#000" opacity=".35"/>
<rect x="${noteX}" y="${top}" width="${noteW}" height="${noteH}" rx="8" fill="url(#paper)"/>
<rect x="${noteX + 18}" y="${top + 18}" width="${noteW - 36}" height="${noteH - 36}" rx="5" fill="none" stroke="${QB.rule}" stroke-width="3"/>
${titleSvg}
${facts.join('')}
${chips}
</g>
<circle cx="${STORY_WIDTH / 2 + 4}" cy="${top + 16}" r="22" fill="#000" opacity=".35"/>
<circle cx="${STORY_WIDTH / 2}" cy="${top + 10}" r="22" fill="url(#pin)"/>
</g>
<text x="${STORY_WIDTH / 2}" y="${H - L.footer}" text-anchor="middle" font-family="Fixel Text" font-weight="600" font-size="40" fill="${QB.cream}"${halo(cover)}>Деталі й заявка — на сайті</text>
<text x="${STORY_WIDTH / 2}" y="${H - L.footer + 60}" text-anchor="middle" font-family="Fixel Text" font-size="40" fill="${QB.brassLight}"${halo(cover)}>${escapeXml(siteHost + gamePath)}</text>
</svg>`;
}
