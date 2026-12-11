import { DEFAULT_TIMEZONE, type GameCardDto } from '@nri/shared';
import { escapeXml, fitLines, type Font, QB, QB_DEFS, textWidth } from '../seo/og-image.js';
import { type DigestGames, digestRange, digestWhen } from './digest.js';

/** Картинка дайджесту для Instagram і Telegram: портрет 4:5. */
export const DIGEST_WIDTH = 1080;
export const DIGEST_HEIGHT = 1350;
/** Скільки ігор уміщає картинка; решта — рядком «І ще N…». */
export const DIGEST_IMAGE_GAMES = 5;

const NOTE_X = 70;
const NOTE_W = DIGEST_WIDTH - NOTE_X * 2;
const NOTE_H = 168;
const NOTE_GAP = 18;
const TOP = 232;
/** Ширина тексту в оголошенні (від x+40 до правого краю з полем). */
const TEXT_PX = NOTE_W - 70;
const TITLE: Font = { family: 'Fixel Display', weight: 700, size: 38 };
const BODY: Font = { family: 'Fixel Text', weight: 400, size: 27 };
const PILL: Font = { family: 'Fixel Text', weight: 600, size: 24 };

/** «1 гра», «2 гри», «5 ігор». */
export function gamesWord(n: number): string {
  const m10 = n % 10;
  const m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return 'гра';
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return 'гри';
  return 'ігор';
}

function note(g: GameCardDto, beginner: boolean, i: number): string {
  const y = TOP + i * (NOTE_H + NOTE_GAP);
  const tilt = i % 2 === 0 ? -0.5 : 0.5;
  const title = fitLines(g.title, TEXT_PX, TITLE, 1)[0] ?? '';
  const system = g.system?.name ?? g.systemOther;
  const place = g.format === 'online' ? 'Онлайн' : `Наживо${g.city ? `, ${g.city}` : ''}`;
  const facts = fitLines([system, place].filter(Boolean).join(', '), TEXT_PX, BODY, 1)[0] ?? '';
  type Tag = { text: string; fill: string };
  const all: (Tag | null)[] = [
    { text: `Місць: ${g.freeSlots}`, fill: QB.wax },
    beginner ? { text: 'Новачкам', fill: QB.woodLight } : null,
    { text: g.priceUah ? `${g.priceUah} грн` : 'Безкоштовно', fill: QB.woodLight },
  ];
  const tags = all.filter((t): t is Tag => t !== null);
  // Бирки праворуч у рядку дати, справа наліво.
  let right = NOTE_X + NOTE_W - 26;
  const pills = tags
    .reverse()
    .map((t) => {
      const w = textWidth(t.text, PILL) + 30;
      right -= w;
      const out = `<rect x="${right}" y="${y + 110}" width="${w}" height="40" rx="8" fill="${t.fill}"/><text x="${right + w / 2}" y="${y + 138}" text-anchor="middle" font-family="Fixel Text" font-weight="600" font-size="24" fill="${QB.cream}">${escapeXml(t.text)}</text>`;
      right -= 10;
      return out;
    })
    .join('');
  // Київський час — типовий, пояс не пишемо; дата обрізається до вільного місця перед бирками.
  const fullWhen = (digestWhen(g) ?? '').replace(` (${DEFAULT_TIMEZONE})`, '');
  const when = fitLines(fullWhen, right - (NOTE_X + 40) - 16, BODY, 1)[0] ?? '';
  return `<g transform="rotate(${tilt} ${DIGEST_WIDTH / 2} ${y + NOTE_H / 2})">
<rect x="${NOTE_X + 6}" y="${y + 8}" width="${NOTE_W}" height="${NOTE_H}" rx="5" fill="#000" opacity=".3"/>
<rect x="${NOTE_X}" y="${y}" width="${NOTE_W}" height="${NOTE_H}" rx="5" fill="url(#paper)"/>
<rect x="${NOTE_X}" y="${y}" width="10" height="${NOTE_H}" fill="${QB.wax}"/>
<text x="${NOTE_X + 40}" y="${y + 54}" font-family="Fixel Display" font-weight="700" font-size="38" fill="${QB.ink}">${escapeXml(title)}</text>
<text x="${NOTE_X + 40}" y="${y + 96}" font-family="Fixel Text" font-size="27" fill="${QB.inkSoft}">${escapeXml(facts)}</text>
<text x="${NOTE_X + 40}" y="${y + 139}" font-family="Fixel Text" font-size="27" fill="${QB.inkSoft}">${escapeXml(when)}</text>
${pills}
</g>`;
}

/**
 * SVG «Відкриті ігри на тиждень»: дерев'яна дошка, до п'яти приколотих оголошень (найближчі першими),
 * далі — скільки ще ігор і де їх шукати. Порожній тиждень — заклик оголосити свою гру.
 */
export function digestSvg(d: DigestGames, siteHost: string): string {
  const shown = d.cards.slice(0, DIGEST_IMAGE_GAMES);
  const rest = d.cards.length - shown.length;
  const notes = shown.map((g, i) => note(g, d.beginners.has(g.id), i)).join('\n');
  const afterY = TOP + shown.length * (NOTE_H + NOTE_GAP) + 38;
  const more =
    shown.length === 0
      ? `<g transform="rotate(-1 ${DIGEST_WIDTH / 2} 600)">
<rect x="${NOTE_X + 86}" y="468" width="${NOTE_W - 160}" height="260" rx="6" fill="#000" opacity=".3"/>
<rect x="${NOTE_X + 80}" y="460" width="${NOTE_W - 160}" height="260" rx="6" fill="url(#paper)"/>
<text x="${DIGEST_WIDTH / 2}" y="575" text-anchor="middle" font-family="Fixel Display" font-weight="700" font-size="50" fill="${QB.ink}">Цього тижня дошка порожня</text>
<text x="${DIGEST_WIDTH / 2}" y="640" text-anchor="middle" font-family="Fixel Text" font-size="32" fill="${QB.wax}">Оголосіть свою гру — це безкоштовно</text>
</g>
<circle cx="${DIGEST_WIDTH / 2}" cy="470" r="16" fill="url(#pin)"/>`
      : rest > 0
        ? `<text x="${DIGEST_WIDTH / 2}" y="${afterY}" text-anchor="middle" font-family="Fixel Text" font-weight="600" font-size="34" fill="${QB.brassLight}">І ще ${rest} ${gamesWord(rest)} на сайті</text>`
        : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${DIGEST_WIDTH}" height="${DIGEST_HEIGHT}" viewBox="0 0 ${DIGEST_WIDTH} ${DIGEST_HEIGHT}">
${QB_DEFS}
<rect width="${DIGEST_WIDTH}" height="${DIGEST_HEIGHT}" fill="url(#wood)"/>
<text x="${DIGEST_WIDTH / 2}" y="120" text-anchor="middle" font-family="Fixel Display" font-weight="700" font-size="64" fill="${QB.cream}">Відкриті ігри на тиждень</text>
<text x="${DIGEST_WIDTH / 2}" y="180" text-anchor="middle" font-family="Fixel Text" font-size="34" fill="${QB.brassLight}">${escapeXml(digestRange(d))}</text>
${notes}
${more}
<text x="${NOTE_X}" y="${DIGEST_HEIGHT - 50}" font-family="Fixel Text" font-weight="600" font-size="30" fill="${QB.cream}">НРІ Асистент</text>
<text x="${DIGEST_WIDTH - NOTE_X}" y="${DIGEST_HEIGHT - 50}" text-anchor="end" font-family="Fixel Text" font-size="30" fill="${QB.brassLight}">${escapeXml(siteHost)}/games</text>
</svg>`;
}
