import { escapeXml, type GameCard, QB, QB_DEFS, wrap } from './og-image.js';

/** Картинка гри для сторіз (Instagram, Telegram, Facebook): вертикаль 9:16. */
export const STORY_WIDTH = 1080;
export const STORY_HEIGHT = 1920;

/**
 * SVG сторіз гри: той самий вміст, що й у картки прев'ю (назва, система, місце, час, бирки), але
 * великим планом на вертикальній дошці. Верх і низ лишаються вільними під інтерфейс сторіз
 * (≈250 px зверху й знизу), тож важливе — посередині.
 */
export function gameStorySvg(card: GameCard, siteHost: string, gamePath: string): string {
  const title = wrap(card.title.join(' '), 18, 4);
  const titleSize = title.length > 2 ? 76 : 88;
  const titleStep = titleSize + 12;
  const noteX = 90;
  const noteW = STORY_WIDTH - noteX * 2;
  const top = 470;
  const titleY0 = top + 140;
  const titleSvg = title
    .map(
      (l, i) =>
        `<text x="${noteX + 60}" y="${titleY0 + i * titleStep}" font-family="Fixel Display" font-weight="700" font-size="${titleSize}" fill="${QB.ink}">${escapeXml(l)}</text>`,
    )
    .join('');
  const factsY0 = titleY0 + (title.length - 1) * titleStep + 96;
  const facts = card.facts
    .flatMap((f) => wrap(f, 34, 2))
    .slice(0, 6)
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
      const w = Math.round(c.length * 17.5 + 52);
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
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${STORY_WIDTH}" height="${STORY_HEIGHT}" viewBox="0 0 ${STORY_WIDTH} ${STORY_HEIGHT}">
${QB_DEFS}
<rect width="${STORY_WIDTH}" height="${STORY_HEIGHT}" fill="url(#wood)"/>
<text x="${STORY_WIDTH / 2}" y="330" text-anchor="middle" font-family="Fixel Display" font-weight="700" font-size="64" fill="${QB.cream}">Шукаю гравців</text>
<text x="${STORY_WIDTH / 2}" y="395" text-anchor="middle" font-family="Fixel Text" font-size="36" fill="${QB.brassLight}">настільна рольова гра</text>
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
<text x="${STORY_WIDTH / 2}" y="${STORY_HEIGHT - 330}" text-anchor="middle" font-family="Fixel Text" font-weight="600" font-size="40" fill="${QB.cream}">Деталі й заявка — на сайті</text>
<text x="${STORY_WIDTH / 2}" y="${STORY_HEIGHT - 270}" text-anchor="middle" font-family="Fixel Text" font-size="40" fill="${QB.brassLight}">${escapeXml(siteHost + gamePath)}</text>
</svg>`;
}
