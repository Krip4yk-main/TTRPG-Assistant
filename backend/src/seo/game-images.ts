import { createHash } from 'node:crypto';
import type { PublicGameDto } from '@nri/shared';
import type { AppDeps } from '../app.js';
import { defaultCoverLoader } from './cover-image.js';
import {
  type CoverData,
  escapeXml,
  fitLines,
  type Font,
  type GameCard,
  gameCard,
  gameCardSvg,
  OG_HEIGHT,
  OG_WIDTH,
  QB,
  QB_DEFS,
  renderPng,
} from './og-image.js';
import { gameStorySvg, weekGameSvg } from './story-card.js';

/** Готовий PNG картки гри в Redis: ключ — хеш вмісту, тож зміна гри (і місць) дає нову картинку. */
export const OG_IMAGE_TTL_SEC = 86_400;
/** Обкладинка не завантажилася — картка без неї тримається в кеші лише стільки. */
const COVER_RETRY_TTL_SEC = 600;
export const ogImageKey = (hash: string) => `og:img:v1:${hash}`;

/**
 * Вміст картки гри і його короткий хеш (ключ кешу й `?v=` в адресі картинки). Хеш — від тексту
 * картки й обкладинки, а не від SVG: малювати треба лише тоді, коли картинки ще немає в кеші.
 */
export function cardOf(
  view: PublicGameDto,
  base: string,
): { card: GameCard; host: string; hash: string } {
  const card = gameCard(view);
  const host = new URL(base).host;
  const hash = createHash('sha256')
    .update(JSON.stringify([card, host, view.id, view.coverUrl ?? null]))
    .digest('hex')
    .slice(0, 16);
  return { card, host, hash };
}

export type GameImageKind = 'og' | 'story' | 'week';

const DRAW: Record<
  GameImageKind,
  (card: GameCard, host: string, path: string, cover: CoverData | null) => string
> = {
  og: (card, host, _path, cover) => gameCardSvg(card, host, cover),
  story: (card, host, path, cover) => gameStorySvg(card, host, path, cover),
  week: (card, host, path, cover) => weekGameSvg(card, host, path, cover),
};

/**
 * Картинка гри (прев'ю 1200×630, сторіз, «Гра тижня») з кешу або щойно намальована з обкладинкою
 * як тлом. Обкладинку не вдалося завантажити чи намалювати — картка на дошці, у кеші ненадовго.
 */
export async function gameImagePng(
  deps: Pick<AppDeps, 'redis' | 'env'> & Partial<Pick<AppDeps, 'coverLoader'>>,
  kind: GameImageKind,
  view: PublicGameDto,
  /** Найдовше чекати обкладинку, мс; не встигла — картка без неї. */
  coverBudgetMs?: number,
): Promise<Buffer> {
  const base = deps.env.PUBLIC_BASE_URL.replace(/\/+$/, '');
  const { card, host, hash } = cardOf(view, base);
  const key = ogImageKey(`${kind}:${hash}`);
  const hit = await deps.redis.getBuffer(key);
  if (hit) return hit;
  const load = view.coverUrl ? (deps.coverLoader ?? defaultCoverLoader)(view.coverUrl) : null;
  let cover = load
    ? await (coverBudgetMs === undefined ? load : within(load, coverBudgetMs))
    : null;
  const path = `/games/${view.id}`;
  let png: Buffer;
  try {
    png = renderPng(DRAW[kind](card, host, path, cover));
  } catch {
    cover = null;
    png = renderPng(DRAW[kind](card, host, path, null));
  }
  const ttl = view.coverUrl && !cover ? COVER_RETRY_TTL_SEC : OG_IMAGE_TTL_SEC;
  await deps.redis.set(key, png, 'EX', ttl);
  return png;
}

/** Чекає `p` не довше за `ms`; не встиг — `null`. */
async function within<T>(p: Promise<T | null>, ms: number): Promise<T | null> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<null>((r) => (timer = setTimeout(() => r(null), ms)));
  try {
    return await Promise.race([p, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** Картка гри без обкладинки й без кешу: запасний шлях, коли щось пішло не так. */
export function plainGamePng(view: PublicGameDto, base: string): Buffer {
  const { card, host } = cardOf(view, base.replace(/\/+$/, ''));
  return renderPng(gameCardSvg(card, host, null));
}

const stamps = new Map<string, Buffer>();

/**
 * Нейтральна дошка з написом (1200×630) замість картки гри в дописі каналу: «Оголошення
 * прибрано», «Набір закрито», «Деталі — на сайті, після входу» тощо. Написів кілька — кеш у пам'яті.
 */
export function stampPng(text: string): Buffer {
  let png = stamps.get(text);
  if (!png) {
    const lines = fitLines(text, OG_WIDTH - 160, STAMP_FONT, 2);
    const y0 = OG_HEIGHT / 2 + 22 - ((lines.length - 1) * 76) / 2;
    png =
      renderPng(`<svg xmlns="http://www.w3.org/2000/svg" width="${OG_WIDTH}" height="${OG_HEIGHT}" viewBox="0 0 ${OG_WIDTH} ${OG_HEIGHT}">
${QB_DEFS}
<rect width="${OG_WIDTH}" height="${OG_HEIGHT}" fill="url(#wood)"/>
${lines
  .map(
    (l, i) =>
      `<text x="${OG_WIDTH / 2}" y="${y0 + i * 76}" text-anchor="middle" font-family="Fixel Display" font-weight="700" font-size="64" fill="${QB.cream}">${escapeXml(l)}</text>`,
  )
  .join('')}
</svg>`);
    if (stamps.size < 20) stamps.set(text, png);
  }
  return png;
}

const STAMP_FONT: Font = { family: 'Fixel Display', weight: 700, size: 64 };
