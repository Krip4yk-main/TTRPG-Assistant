import { readFileSync } from 'node:fs';
import { Router } from 'express';
import { eq } from 'drizzle-orm';
import {
  type GameCardDto,
  isOpenByDate,
  isRestrictedGame,
  LANDING_CITIES,
  LANDING_FIXED,
  gameEventLd,
  landingCity,
  websiteLd,
  type PublicGameDto,
  type RestrictedGameDto,
  type SearchFiltersInput,
} from '@nri/shared';
import type { AppDeps } from '../app.js';
import { games, gameSystems } from '../db/schema/index.js';
import { searchGames } from '../games/games.search.js';
import { loadGames, toGameDto } from '../games/games.service.js';
import { toGameView } from '../games/games.visibility.js';
import { logger } from '../lib/logger.js';
import { digestWhen } from '../marketing/digest.js';
import { cardOf } from './game-images.js';
import { OG_HEIGHT, OG_WIDTH } from './og-image.js';

/**
 * Сторінки для пошукових ботів (Google, Bing…): той самий вміст, що бачать люди в застосунку, але
 * одразу готовим HTML, без JavaScript. nginx скеровує сюди ботів за user agent (`$crawler`), люди
 * отримують звичайний застосунок. Тексти — з того самого `uk.json`, що й у фронтенду.
 */

/** Кеш готової сторінки: коротко, щоб модерація й закриття гри швидко доходили до пошуковиків. */
const PAGE_TTL_SEC = 60;
/** Скільки ігор показує добірка (як `LANDING_LIMIT` фронтенду). */
const LANDING_LIMIT = 12;
const SITE = 'НРІ Асистент';
const NO_CATALOG_REFS = { contentWarningIds: [], lineWarningIds: [], veilWarningIds: [] };

// ---------- тексти ----------

type Dict = Record<string, unknown>;
let dict: Dict | null = null;

/** Тексти фронтенду (`frontend/src/assets/i18n/uk.json`; в образі бекенду — той самий шлях). */
function texts(): Dict {
  if (dict) return dict;
  try {
    const url = new URL('../../../frontend/src/assets/i18n/uk.json', import.meta.url);
    dict = JSON.parse(readFileSync(url, 'utf8')) as Dict;
  } catch (err) {
    logger.error({ err }, 'crawler pages: texts not found');
    dict = {};
  }
  return dict;
}

/** Тексти сайту на місці (інакше сторінки вийшли б порожніми — краще 503, ніж «тонкий» вміст). */
export const textsReady = (): boolean => Object.keys(texts()).length > 0;

/** Текст за ключем із підстановкою `{{name}}`; немає — порожньо. */
export function t(key: string, params: Record<string, string | number> = {}): string {
  let v: unknown = texts();
  for (const part of key.split('.')) v = (v as Dict | undefined)?.[part];
  if (typeof v !== 'string') return '';
  return v.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k: string) => String(params[k] ?? ''));
}

// ---------- HTML ----------

const ESC: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ESC[c]!);
/** JSON-LD у `<script>`: без `</script>` усередині. */
const ld = (data: unknown) =>
  `<script type="application/ld+json">${JSON.stringify(data).replace(/</g, '\\u003c')}</script>`;

interface Page {
  title: string;
  description: string;
  /** Шлях сторінки (канонічна адреса); `null` — без canonical (сторінка «немає»). */
  path: string | null;
  body: string;
  jsonLd?: unknown[];
  image?: { url: string; alt: string };
  noindex?: boolean;
}

function render(base: string, p: Page): string {
  const url = p.path === null ? null : `${base}${p.path}`;
  const head = [
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${esc(p.title)}</title>`,
    `<meta name="description" content="${esc(p.description)}">`,
    ...(url ? [`<link rel="canonical" href="${esc(url)}">`] : []),
    `<meta property="og:site_name" content="${SITE}">`,
    '<meta property="og:type" content="website">',
    `<meta property="og:title" content="${esc(p.title)}">`,
    `<meta property="og:description" content="${esc(p.description)}">`,
    ...(url ? [`<meta property="og:url" content="${esc(url)}">`] : []),
    ...(p.image
      ? [
          `<meta property="og:image" content="${esc(p.image.url)}">`,
          `<meta property="og:image:width" content="${OG_WIDTH}">`,
          `<meta property="og:image:height" content="${OG_HEIGHT}">`,
          `<meta property="og:image:alt" content="${esc(p.image.alt)}">`,
        ]
      : []),
    ...(p.noindex ? ['<meta name="robots" content="noindex">'] : []),
    ...(p.jsonLd ?? []).map(ld),
  ];
  const nav = [
    ['/games', t('titles.games')],
    ...LANDING_FIXED.map((f) => [`/games/${f}`, t(`collections.${f}.short`)]),
    ['/newcomers', t('nav.newcomers') || 'Новачку'],
    ['/systems', t('titles.systems')],
  ]
    .filter(([, label]) => label)
    .map(([href, label]) => `<a href="${href}">${esc(label!)}</a>`)
    .join(' · ');
  const foot = [
    ['/about', 'Про проєкт'],
    ['/terms', 'Умови'],
    ['/privacy', 'Конфіденційність'],
  ]
    .map(([href, label]) => `<a href="${href}">${label}</a>`)
    .join(' · ');
  return `<!doctype html>
<html lang="uk">
<head>
${head.join('\n')}
</head>
<body>
<header><a href="/">${SITE}</a><nav>${nav}</nav></header>
<main>
${p.body}
</main>
<footer>${foot}</footer>
</body>
</html>
`;
}

// ---------- ігри ----------

type ListItem = GameCardDto | RestrictedGameDto;

/** Рядок гри в списку: назва-посилання й коротко — система, місце, коли, місця, ціна. */
function gameItem(g: ListItem): string {
  const link = `<a href="/games/${g.id}">${esc(g.title)}</a>`;
  if (!('freeSlots' in g)) return `<li>${link} — ${esc(g.ageRating)}</li>`;
  const facts = [
    g.system?.name ?? g.systemOther,
    g.format === 'online' ? 'онлайн' : `наживо${g.city ? `, ${g.city}` : ''}`,
    digestWhen(g),
    g.freeSlots > 0 ? `вільних місць: ${g.freeSlots}` : 'місць немає',
    g.priceUah ? `${g.priceUah} грн за сесію` : 'безкоштовно',
  ].filter((s): s is string => !!s);
  return `<li>${link} — ${esc(facts.join(' · '))}</li>`;
}

function gamesList(items: ListItem[]): string {
  return items.length ? `<ul>\n${items.map(gameItem).join('\n')}\n</ul>` : '';
}

/** schema.org ItemList зі сторінок ігор (як `gamesListLd` фронтенду). */
const listLd = (name: string, ids: number[], base: string) => ({
  '@context': 'https://schema.org',
  '@type': 'ItemList',
  name,
  itemListElement: ids.map((id, i) => ({
    '@type': 'ListItem',
    position: i + 1,
    url: `${base}/games/${id}`,
  })),
});

/** Посилання на інші добірки: сталі, міста й (якщо є) системи з відкритими іграми. */
function otherCollections(skip: string): string {
  const fixed = LANDING_FIXED.filter((f) => `/games/${f}` !== skip)
    .map((f) => `<li><a href="/games/${f}">${esc(t(`collections.${f}.short`))}</a></li>`)
    .join('');
  const cities = LANDING_CITIES.filter((c) => `/games/city/${c.slug}` !== skip)
    .map((c) => `<li><a href="/games/city/${c.slug}">${esc(c.name)}</a></li>`)
    .join('');
  return `<nav>
<h2>${esc(t('collections.other.title'))}</h2>
<ul>${fixed}</ul>
<h3>${esc(t('collections.other.cities'))}</h3>
<ul>${cities}</ul>
<p><a href="/systems">${esc(t('collections.other.systems'))}</a></p>
</nav>`;
}

async function nearest(deps: AppDeps, filters: SearchFiltersInput) {
  const { items, nextCursor } = await searchGames(deps, undefined, {
    ...filters,
    sort: 'soonest',
    limit: LANDING_LIMIT,
  });
  return { items, more: nextCursor !== null };
}

// ---------- сторінки ----------

type Collection = { key: string; params: Record<string, string>; filters: SearchFiltersInput };

async function collectionOf(
  deps: AppDeps,
  kind: string,
  slug?: string,
): Promise<Collection | null> {
  switch (kind) {
    case 'online':
      return { key: kind, params: {}, filters: { format: 'online' } };
    case 'newcomers':
      return { key: kind, params: {}, filters: { newcomers: true } };
    case 'oneshots':
      return { key: kind, params: {}, filters: { kind: 'oneshot' } };
    case 'city': {
      const c = landingCity(slug ?? '');
      return c
        ? {
            key: kind,
            params: { name: c.name, where: c.where },
            filters: { format: 'offline', city: c.name },
          }
        : null;
    }
    case 'system': {
      if (!/^[a-z0-9-]{1,80}$/.test(slug ?? '')) return null;
      const [s] = await deps.db
        .select({ id: gameSystems.id, name: gameSystems.name })
        .from(gameSystems)
        .where(eq(gameSystems.slug, slug!));
      return s ? { key: kind, params: { name: s.name }, filters: { systemIds: [s.id] } } : null;
    }
    default:
      return null;
  }
}

async function collectionPage(deps: AppDeps, base: string, path: string, c: Collection) {
  const k = (x: string) => t(`collections.${c.key}.${x}`, c.params);
  const { items } = await nearest(deps, c.filters);
  const body = `<h1>${esc(k('title'))}</h1>
<p>${esc(k('intro'))}</p>
${c.key === 'newcomers' ? `<p><a href="/newcomers">${esc(t('collections.newcomersGuide'))}</a></p>` : ''}
${
  items.length
    ? `<h2>${esc(t('collections.gamesHeading'))}</h2>\n${gamesList(items)}\n<p><a href="/games">${esc(t('collections.allFilters'))}</a></p>`
    : `<h2>${esc(t('collections.empty.title'))}</h2>\n<p>${esc(t('collections.empty.text'))}</p>`
}
${otherCollections(path)}`;
  return render(base, {
    title: `${k('title')} — ${SITE}`,
    description: k('description'),
    path,
    body,
    ...(items.length
      ? {
          jsonLd: [
            listLd(
              k('title'),
              items.map((g) => g.id),
              base,
            ),
          ],
        }
      : {}),
  });
}

async function homePage(deps: AppDeps, base: string) {
  const { items } = await nearest(deps, {});
  const gm = ['time', 'applications', 'reminders'].map((x) => t(`landing.gm.${x}`));
  const player = ['schedule', 'where', 'safety'].map((x) => t(`landing.player.${x}`));
  const li = (xs: string[]) =>
    xs
      .filter(Boolean)
      .map((x) => `<li>${esc(x)}</li>`)
      .join('');
  const body = `<h1>${esc(t('landing.title'))}</h1>
<p>${esc(t('landing.lead'))}</p>
<p>${esc(t('landing.free'))}</p>
<h2>${esc(t('landing.gm.title'))}</h2>
<ul>${li(gm)}</ul>
<p><a href="/time">${esc(t('landing.findTime'))}</a></p>
<h2>${esc(t('landing.player.title'))}</h2>
<ul>${li(player)}</ul>
<p><a href="/games">${esc(t('landing.player.find'))}</a> · <a href="/newcomers">${esc(t('landing.player.firstTime'))}</a></p>
${items.length ? `<h2>${esc(t('collections.gamesHeading'))}</h2>\n${gamesList(items)}` : ''}
${otherCollections('')}`;
  // Той самий опис, що в `<meta name="description">` застосунку (frontend/src/index.html).
  const description = 'НРІ Асистент — пошук настільних рольових ігор і організація своєї групи';
  return render(base, {
    title: `${SITE} — ${t('landing.title')}`,
    description,
    path: '',
    body,
    jsonLd: [websiteLd(base)],
  });
}

// ---------- «Новачку» ----------

/** Розділи «Новачку»: адреса під `/newcomers` → ключ текстів (як `NEWCOMER_CHAPTERS` фронтенду). */
const GUIDE: Readonly<Record<string, string>> = {
  '': 'overview',
  'what-is': 'whatIs',
  'after-bg3': 'afterBg3',
  'first-game': 'firstGame',
  'on-site': 'onSite',
  faq: 'faq',
};
/** Підписи кнопок у розділах «Першої гри»: не вміст. */
const BUTTONS = new Set(['find', 'systems']);

/** Група текстів за ключем; немає — порожня. */
function group(key: string): Dict {
  let v: unknown = texts();
  for (const part of key.split('.')) v = (v as Dict | undefined)?.[part];
  return v && typeof v === 'object' ? (v as Dict) : {};
}
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const list = (v: unknown, tag: 'ul' | 'ol' = 'ul'): string => {
  const items = Array.isArray(v) ? v.map(str).filter(Boolean) : [];
  return items.length ? `<${tag}>${items.map((x) => `<li>${esc(x)}</li>`).join('')}</${tag}>` : '';
};
const section = (title: unknown, ...body: string[]): string =>
  [`<h2>${esc(str(title))}</h2>`, ...body.filter(Boolean)].join('\n');
const para = (v: unknown): string => (str(v) ? `<p>${esc(str(v))}</p>` : '');

/** Посилання на всі розділи, крім відкритого, з коротким описом. */
const guideLinks = (current: string): string =>
  `<nav>
<h2>${esc(t('newcomers.guide.overview.chaptersTitle'))}</h2>
<ul>${Object.entries(GUIDE)
    .filter(([path]) => path !== current)
    .map(([path, key]) => {
      const about = t(`newcomers.guide.overview.about.${key}`);
      const href = path ? `/newcomers/${path}` : '/newcomers';
      return `<li><a href="${href}">${esc(t(`newcomers.guide.chapters.${key}`))}</a>${about ? ` — ${esc(about)}` : ''}</li>`;
    })
    .join('')}</ul>
<p><a href="/games/newcomers">${esc(t('newcomers.guide.overview.find'))}</a> · <a href="/time">${esc(t('landing.findTime'))}</a> · <a href="/systems">${esc(t('titles.systems'))}</a></p>
</nav>`;

/** Тіло розділу: ті самі частини й порядок, що на сайті (зокрема згорнуті «Детальніше»). */
function guideBody(key: string, guide: Dict): string {
  switch (key) {
    case 'overview':
      return [
        section(
          guide['pathsTitle'],
          ...Object.values(guide['paths'] as Dict).map((p) => para((p as Dict)['text'])),
        ),
        section(guide['quickTitle'], list(guide['quick'], 'ol')),
      ].join('\n');
    case 'faq':
      return Object.values(guide['items'] as Dict)
        .map((x) => section((x as Dict)['q'], para((x as Dict)['a'])))
        .join('\n');
    case 'firstGame':
      return Object.values(guide)
        .filter((x): x is Dict => !!x && typeof x === 'object')
        .map(({ title, text, ...rest }) =>
          section(
            title,
            para(text),
            list(Object.entries(rest).flatMap(([k, v]) => (BUTTONS.has(k) ? [] : [v]))),
          ),
        )
        .join('\n');
    default:
      return Object.values(guide['sections'] as Dict)
        .map((x) => x as Dict)
        .map((x) => section(x['title'], para(x['text']), list(x['items'])))
        .join('\n');
  }
}

/** Сторінка розділу «Новачку»; невідомий розділ — `null` (404). */
function guidePage(base: string, path: string): string | null {
  const key = Object.hasOwn(GUIDE, path) ? GUIDE[path]! : null;
  if (!key) return null;
  const guide = group(key === 'firstGame' ? 'firstGame' : `newcomers.guide.${key}`);
  const title = str(guide['title']);
  const lead = str(guide['lead']);
  return render(base, {
    title: `${title} — ${SITE}`,
    description: lead,
    path: path ? `/newcomers/${path}` : '/newcomers',
    body: `<article>
<h1>${esc(title)}</h1>
<p>${esc(lead)}</p>
${guideBody(key, guide)}
</article>
${guideLinks(path)}`,
    image: { url: `${base}/api/og/site/newcomers.png`, alt: t('newcomers.guide.name') },
  });
}

/** Кілька абзаців опису майстра: порожні рядки — межі абзаців. */
const paragraphs = (text: string) =>
  text
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<p>${esc(p).replace(/\n/g, '<br>')}</p>`)
    .join('\n');

/**
 * Сторінка гри: повна — лише відкрита, не вікова й не прихована з пошуку; інша наявна — порожня з
 * `noindex`; немає гри — `null` (404).
 */
async function gamePage(deps: AppDeps, base: string, id: number): Promise<string | null> {
  const [l] = await loadGames(deps, eq(games.id, id));
  if (!l) return null;
  const row = l.row;
  const now = new Date();
  const open =
    (row.status === 'recruiting' || row.status === 'started') &&
    row.ageRating === 'none' &&
    row.deadAt === null &&
    !row.unlisted &&
    isOpenByDate(row, now);
  const view = open
    ? toGameView(toGameDto(l, NO_CATALOG_REFS, now), row.gmUserId, null, false, now)
    : null;
  if (!view || isRestrictedGame(view)) {
    // Гра є, але не для пошуку (закрита, вікова, прихована, чернетка): без деталей і без індексації.
    return render(base, {
      title: SITE,
      description: '',
      path: `/games/${id}`,
      body: `<p><a href="/games">${esc(t('titles.games'))}</a></p>`,
      noindex: true,
    });
  }
  const g = view as PublicGameDto;
  const { card, hash } = cardOf(g, base);
  const recruiting = g.status === 'recruiting' || (g.status === 'started' && g.showWhenFull);
  const event = recruiting ? gameEventLd(g, base) : null;
  const gmLink = g.gm.nickname
    ? `<a href="/users/${esc(g.gm.publicId)}">${esc(g.gm.nickname)}</a>`
    : 'Майстер';
  const body = `<article>
<h1>${esc(g.title)}</h1>
<ul>${card.facts.map((f) => `<li>${esc(f)}</li>`).join('')}</ul>
<p>${card.chips.map(esc).join(' · ')}</p>
<p>Майстер: ${gmLink}</p>
${g.description ? `<h2>Про гру</h2>\n${paragraphs(g.description)}` : ''}
</article>
<p><a href="/games">${esc(t('titles.games'))}</a></p>`;
  const lead = [card.facts.join(', '), g.description.replace(/\s+/g, ' ').trim()]
    .filter(Boolean)
    .join('. ');
  return render(base, {
    title: `${g.title} — ${SITE}`,
    description: lead.length > 200 ? `${lead.slice(0, 199).trimEnd()}…` : lead,
    path: `/games/${g.id}`,
    body,
    // Event — як у застосунку: лише поки набір триває й відома найближча сесія.
    ...(event ? { jsonLd: [event] } : {}),
    image: {
      url: `${base}/api/og/games/${g.id}/image.png?v=${hash}`,
      alt: `Оголошення про набір гравців: ${g.title}`,
    },
  });
}

// ---------- маршрути ----------

/**
 * `/api/seo/...` — сторінки для пошукових ботів (nginx переписує на них `/`, `/games/:id` і
 * добірки). Немає такої сторінки — 404 (бот бачить «немає», як і людина в застосунку). Готовий
 * HTML кешується в Redis на 5 хв.
 */
export function crawlerPagesRouter(deps: AppDeps): Router {
  const base = deps.env.PUBLIC_BASE_URL.replace(/\/+$/, '');
  const router = Router();

  const send = async (
    res: import('express').Response,
    key: string,
    make: () => Promise<string | null>,
  ) => {
    if (!textsReady()) {
      res.status(503).set('Retry-After', '600').type('text/plain').send('Service unavailable');
      return;
    }
    const cacheKey = `seo:page:v1:${key}`;
    let html = await deps.redis.get(cacheKey).catch(() => null);
    if (!html) {
      html = await make();
      if (html) await deps.redis.set(cacheKey, html, 'EX', PAGE_TTL_SEC).catch(() => null);
    }
    if (!html) {
      res
        .status(404)
        .type('html')
        .send(
          render(base, {
            title: `Сторінку не знайдено — ${SITE}`,
            description: '',
            path: null,
            body: `<h1>Сторінку не знайдено</h1>\n<p><a href="/games">${esc(t('titles.games'))}</a></p>`,
            noindex: true,
          }),
        );
      return;
    }
    // Та сама адреса людям віддає застосунок: спільні кеші (Cloudflare, проксі) цю сторінку не
    // зберігають, щоб людина не отримала сторінку бота, а бот — застосунок.
    res
      .set({ 'Cache-Control': `private, max-age=${PAGE_TTL_SEC}`, Vary: 'User-Agent' })
      .type('html')
      .send(html);
  };

  router.get('/home', (_req, res) => send(res, 'home', () => homePage(deps, base)));

  /**
   * Ті самі адреси, що в застосунку, з префіксом `/api/seo` (так їх простіше переписувати й у
   * Cloudflare: `concat("/api/seo", шлях)`): `/games/<id>`, `/games/online|newcomers|oneshots`,
   * `/games/city/<slug>`, `/games/system/<slug>`. Решта (`/games/new`, `/games/<id>/edit`…) — 404.
   */
  router.get('/games/:a', async (req, res) => {
    const a = String(req.params.a);
    if ((LANDING_FIXED as readonly string[]).includes(a)) {
      const c = await collectionOf(deps, a);
      await send(res, `c:${a}`, async () =>
        c ? collectionPage(deps, base, `/games/${a}`, c) : null,
      );
      return;
    }
    const id = /^\d{1,15}$/.test(a) ? Number(a) : NaN;
    await send(res, `g:${Number.isSafeInteger(id) ? id : 'x'}`, async () =>
      Number.isSafeInteger(id) ? gamePage(deps, base, id) : null,
    );
  });

  // «Новачку» та її розділи: статті, які шукають у Google.
  router.get(['/newcomers', '/newcomers/:path'], async (req, res) => {
    const path = String(req.params.path ?? '');
    const known = Object.hasOwn(GUIDE, path);
    await send(res, `n:${known ? path : 'x'}`, async () => guidePage(base, path));
  });

  router.get('/games/:kind/:slug', async (req, res) => {
    const kind = String(req.params.kind);
    const slug = String(req.params.slug);
    const known = (kind === 'city' || kind === 'system') && /^[a-z0-9-]{1,80}$/.test(slug);
    await send(res, `c:${known ? `${kind}:${slug}` : 'x'}`, async () => {
      const c = known ? await collectionOf(deps, kind, slug) : null;
      return c ? collectionPage(deps, base, `/games/${kind}/${slug}`, c) : null;
    });
  });

  return router;
}
