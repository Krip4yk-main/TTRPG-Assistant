import type { PublicProfileDto } from '@nri/shared';
import {
  chipWidth,
  clean,
  escapeXml,
  fitLines,
  type Font,
  OG_HEIGHT,
  OG_WIDTH,
  QB,
  QB_DEFS,
} from './og-image.js';

/** Що написано на картці профілю: лише те, що бачить гість на сторінці профілю. */
export interface ProfileCard {
  nickname: string;
  facts: string[];
  chips: string[];
}

/** Рейтинг з одним знаком після коми, як на сайті: 4,6. */
const rating = (n: number): string => n.toFixed(1).replace('.', ',');

/** Картка профілю з гостьового виду профілю. */
export function profileCard(p: PublicProfileDto): ProfileCard {
  const gmGames = (p.gamesAsGm ?? []).filter((g) => !('restricted' in g));
  const recruiting = gmGames.some((g) => 'status' in g && g.status === 'recruiting');
  const facts = [
    p.city ? `Місто: ${clean(p.city)}` : null,
    gmGames.length > 0 ? 'Веде настільні рольові ігри' : 'Грає в настільні рольові ігри',
  ].filter((s): s is string => s !== null);
  const chips = [
    p.ratings.gm ? `Рейтинг майстра ${rating(p.ratings.gm.overall)}` : null,
    p.welcomesNewcomers ? 'Радий новачкам' : null,
    recruiting ? 'Набирає гравців' : null,
  ].filter((s): s is string => s !== null);
  return { nickname: clean(p.nickname ?? 'Профіль'), facts, chips };
}

const TEXT_PX = 960;

/** SVG картки профілю 1200×630 у стилі картки гри. */
export function profileCardSvg(card: ProfileCard, siteHost: string): string {
  const big: Font = { family: 'Fixel Display', weight: 700, size: 76 };
  const name = fitLines(card.nickname, TEXT_PX, big, 1)[0] ?? '';
  const body: Font = { family: 'Fixel Text', weight: 400, size: 34 };
  const facts = card.facts
    .flatMap((f) => fitLines(f, TEXT_PX, body, 1))
    .map(
      (l, i) =>
        `<text x="118" y="${300 + i * 48}" font-family="Fixel Text" font-size="34" fill="${QB.inkSoft}">${escapeXml(l)}</text>`,
    )
    .join('');
  let x = 118;
  const chips = card.chips
    .map((c, i) => {
      const w = chipWidth(c);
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
<text x="118" y="116" font-family="Fixel Text" font-weight="600" font-size="28" fill="${QB.wax}">Профіль на НРІ Асистенті</text>
<text x="118" y="222" font-family="Fixel Display" font-weight="700" font-size="76" fill="${QB.ink}">${escapeXml(name)}</text>
${facts}
${chips}
</g>
<circle cx="600" cy="62" r="15" fill="#000" opacity=".35" transform="translate(3 4)"/>
<circle cx="600" cy="62" r="15" fill="url(#pin)"/>
<text x="76" y="606" font-family="Fixel Text" font-weight="600" font-size="26" fill="${QB.cream}">НРІ Асистент</text>
<text x="1124" y="606" text-anchor="end" font-family="Fixel Text" font-size="26" fill="${QB.brassLight}">${escapeXml(siteHost)}</text>
</svg>`;
}
