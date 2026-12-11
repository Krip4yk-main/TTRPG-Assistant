import { bestTimePollCells, timePollHours, type TimePollDto } from '@nri/shared';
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

/** Що написано на картці опитування «Спільний час» (без імен тих, хто відповів). */
export interface TimeCard {
  title: string;
  facts: string[];
  chips: string[];
}

/** День опитування (`startDate` + `day`) як календарна дата: «сб, 12 груд.». */
function dayLabel(startDate: string, day: number): string {
  const [y, m, d] = startDate.split('-').map(Number) as [number, number, number];
  return new Intl.DateTimeFormat('uk-UA', {
    timeZone: 'UTC',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  }).format(new Date(Date.UTC(y, m - 1, d + day)));
}

/** Година «19:00»; кінець доби — «24:00», а не «00:00». */
const hh = (h: number): string => `${String(h).padStart(2, '0')}:00`;

/** «1 відповідь», «2 відповіді», «5 відповідей». */
export function answersWord(n: number): string {
  const m10 = n % 10;
  const m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return 'відповідь';
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return 'відповіді';
  return 'відповідей';
}

/** Картка з опитування: назва, дні й години, скільки відповіли, найкращий поки час. */
export function timeCard(p: TimePollDto): TimeCard {
  const hours = timePollHours(p);
  const range =
    p.days === 1
      ? dayLabel(p.startDate, 0)
      : `${dayLabel(p.startDate, 0)} — ${dayLabel(p.startDate, p.days - 1)}`;
  const facts = [`${range}, ${hh(p.fromHour)}–${hh(p.toHour)}`];
  const n = p.answers.length;
  const [best] = bestTimePollCells(p, 1);
  if (n === 0) facts.push('Поки ніхто не відповів — будьте першими');
  else {
    facts.push(`Уже ${n} ${answersWord(n)}`);
    if (best) {
      const day = Math.floor(best.cell / hours);
      const hour = p.fromHour + (best.cell % hours);
      facts.push(
        `Найкраще поки: ${dayLabel(p.startDate, day)}, ${hh(hour)} — ${best.names.length} з ${n}`,
      );
    }
  }
  return {
    title: clean(p.title),
    facts,
    chips: ['Відмітьте, коли можете', 'Без реєстрації'],
  };
}

const TEXT_PX = 960;

/** SVG картки опитування 1200×630 у стилі решти карток. */
export function timeCardSvg(card: TimeCard, siteHost: string): string {
  const big: Font = { family: 'Fixel Display', weight: 700, size: 64 };
  const one = fitLines(card.title, TEXT_PX, big, 1);
  const titleFont: Font = one[0] === card.title ? big : { ...big, size: 56 };
  const title = one[0] === card.title ? one : fitLines(card.title, TEXT_PX, titleFont, 2);
  const step = titleFont.size + 8;
  const titleSvg = title
    .map(
      (l, i) =>
        `<text x="118" y="${190 + i * step}" font-family="Fixel Display" font-weight="700" font-size="${titleFont.size}" fill="${QB.ink}">${escapeXml(l)}</text>`,
    )
    .join('');
  const body: Font = { family: 'Fixel Text', weight: 400, size: 31 };
  const y0 = 190 + (title.length - 1) * step + 66;
  const facts = card.facts
    .map((f) => fitLines(f, TEXT_PX, body, 1)[0] ?? '')
    .map(
      (l, i) =>
        `<text x="118" y="${y0 + i * 44}" font-family="Fixel Text" font-size="31" fill="${QB.inkSoft}">${escapeXml(l)}</text>`,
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
<text x="118" y="112" font-family="Fixel Text" font-weight="600" font-size="28" fill="${QB.wax}">Спільний час: коли всім зручно?</text>
${titleSvg}
${facts}
${chips}
</g>
<circle cx="600" cy="62" r="15" fill="#000" opacity=".35" transform="translate(3 4)"/>
<circle cx="600" cy="62" r="15" fill="url(#pin)"/>
<text x="76" y="606" font-family="Fixel Text" font-weight="600" font-size="26" fill="${QB.cream}">НРІ Асистент</text>
<text x="1124" y="606" text-anchor="end" font-family="Fixel Text" font-size="26" fill="${QB.brassLight}">${escapeXml(siteHost)}</text>
</svg>`;
}
