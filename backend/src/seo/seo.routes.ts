import { type RequestHandler, Router } from 'express';
import { createHash } from 'node:crypto';
import { and, asc, eq, inArray } from 'drizzle-orm';
import {
  isOpenByDate,
  isRestrictedGame,
  LANDING_FIXED,
  landingCityByName,
  type PublicGameDto,
  SUPPORT_URL,
} from '@nri/shared';
import type { AppDeps } from '../app.js';
import { games, gameSystems, users } from '../db/schema/index.js';
import { listedGamePredicate } from '../games/games.search.js';
import { loadGames, toGameDto } from '../games/games.service.js';
import { toGameView } from '../games/games.visibility.js';
import { getPublicProfile, getPublicProfileHead } from '../profiles/profiles.service.js';
import { type ProfileCard, profileCard, profileCardSvg } from './profile-card.js';
import { timeCard, timeCardSvg } from './time-card.js';
import { getTimePoll } from '../time-polls/time-polls.js';
import { AppError } from '../http/errors.js';
import { truncateDescription } from './excerpt.js';
import {
  type CoverData,
  type GameCard,
  gameCard,
  gameCardSvg,
  OG_HEIGHT,
  OG_WIDTH,
  renderPng,
} from './og-image.js';
import { SITE_CARD_TEXT, SITE_CARDS, type SiteCardKind, siteCardPng } from './site-card.js';
import { SITEMAP_KEY } from './sitemap-cache.js';
import { defaultCoverLoader } from './cover-image.js';
import { gameStorySvg, weekGameSvg } from './story-card.js';

const SITE_NAME = 'НРІ Асистент';
const NEUTRAL_TITLE = SITE_NAME;
const SITEMAP_LIMIT = 50_000;
const SITEMAP_TTL_SEC = 600;
const CACHE = 'public, max-age=3600';

/** Сторінка для спонсорів (`/sponsors`): статичні OG-метадані, картинка — промо 1920×1080 з ассетів фронтенду. */
export const SPONSORS_PATH = '/sponsors';
/** Розділи сторінки «Новачку» (План 73; той самий перелік, що й маршрути сайту). */
export const NEWCOMERS_PATHS = [
  '/newcomers',
  '/newcomers/what-is',
  '/newcomers/after-bg3',
  '/newcomers/first-game',
  '/newcomers/on-site',
  '/newcomers/faq',
] as const;
/** Окрема легка картинка для прев'ю (1200×630 JPEG): PNG 1920 завеликий для ботів і WhatsApp. */
export const SPONSORS_OG_IMAGE_PATH = '/assets/promo/nri-promo-og.jpg';
const SPONSORS_TITLE = `Спонсорам — ${SITE_NAME}`;
const SPONSORS_DESCRIPTION =
  'НРІ Асистент — безкоштовний український сервіс пошуку настільних рольових ігор для гравців і майстрів. Шукаємо спонсорів: t.me/krip4yk.';
/** Список спонсорів (`/sponsors/list`, План 24): статичні OG-метадані без даних самих спонсорів. */
export const SPONSORS_LIST_PATH = '/sponsors/list';
const SPONSORS_LIST_TITLE = `Спонсори — ${SITE_NAME}`;
const SPONSORS_LIST_DESCRIPTION =
  'Спонсори НРІ Асистента — безкоштовного українського сервісу пошуку настільних рольових ігор. Дякуємо всім, хто підтримує проєкт!';
const SPONSORS_OG_IMAGE_ALT =
  'Промо НРІ Асистента: «Знайди свою партію.» Сервіс пошуку настільних рольових ігор для гравців і майстрів, 10 дизайнів на вибір. Шукаємо спонсорів: t.me/krip4yk.';

const ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};
/** Екранування для HTML-тексту й атрибутів (і для XML). */
export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ESCAPES[c]!);
}

type OgInput = {
  title: string;
  /** Без адреси — без `og:url` (бот бере посилання, яке йому дали). */
  url?: string;
  type: 'website' | 'profile';
  description?: string;
  image?: string | null;
  /** Розміри й опис картинки (`og:image:width/height/alt`) — лише разом з `image`. */
  imageWidth?: number;
  imageHeight?: number;
  imageAlt?: string;
  noindex?: boolean;
};

function renderOg(o: OgInput): string {
  const title = escapeHtml(o.title);
  const tags = [
    `<title>${title}</title>`,
    `<meta property="og:site_name" content="${escapeHtml(SITE_NAME)}">`,
    `<meta property="og:type" content="${o.type}">`,
    `<meta property="og:title" content="${title}">`,
    `<meta name="twitter:card" content="${o.image?.startsWith('https://') ? 'summary_large_image' : 'summary'}">`,
    `<meta name="twitter:title" content="${title}">`,
  ];
  if (o.url) tags.splice(4, 0, `<meta property="og:url" content="${escapeHtml(o.url)}">`);
  if (o.description) {
    const d = escapeHtml(o.description);
    tags.push(
      `<meta name="description" content="${d}">`,
      `<meta property="og:description" content="${d}">`,
      `<meta name="twitter:description" content="${d}">`,
    );
  }
  if (o.image?.startsWith('https://')) {
    const i = escapeHtml(o.image);
    tags.push(
      `<meta property="og:image" content="${i}">`,
      `<meta name="twitter:image" content="${i}">`,
    );
    if (o.imageWidth && o.imageHeight) {
      tags.push(
        `<meta property="og:image:width" content="${o.imageWidth}">`,
        `<meta property="og:image:height" content="${o.imageHeight}">`,
      );
    }
    if (o.imageAlt) {
      const a = escapeHtml(o.imageAlt);
      tags.push(
        `<meta property="og:image:alt" content="${a}">`,
        `<meta name="twitter:image:alt" content="${a}">`,
      );
    }
  }
  if (o.noindex) tags.push('<meta name="robots" content="noindex">');
  return `<!doctype html>\n<html lang="uk">\n<head>\n<meta charset="utf-8">\n${tags.join('\n')}\n</head>\n<body></body>\n</html>\n`;
}

function sendHtml(res: import('express').Response, html: string, status = 200): void {
  res.status(status).type('html').send(html);
}

function neutral(url: string): string {
  return renderOg({ title: NEUTRAL_TITLE, url, type: 'website', noindex: true });
}

/**
 * Краулери для навчання ШІ — заборонено (див. AI_POLICY.md); звичайні пошуковики індексують як раніше.
 * Це прохання, яке шанують сумлінні боти; юридично захищає ліцензія (LICENSE).
 */
export const AI_CRAWLERS = [
  'GPTBot',
  'ClaudeBot',
  'anthropic-ai',
  'CCBot',
  'Google-Extended',
  'Applebot-Extended',
  'PerplexityBot',
  'Bytespider',
  'meta-externalagent',
  'cohere-ai',
  'cohere-training-data-crawler',
  'Diffbot',
  'omgili',
  'Timpibot',
  'ImagesiftBot',
] as const;
const AI_CRAWLERS_BLOCK = AI_CRAWLERS.map((ua) => `User-agent: ${ua}\nDisallow: /\n\n`).join('');

/** Маршрути поза `/api`: `/sitemap.xml`, `/robots.txt` (без сесії, CSRF і rate limiter). */
export function seoRootRouter(deps: AppDeps): Router {
  const { db, env } = deps;
  const base = env.PUBLIC_BASE_URL.replace(/\/+$/, '');
  const router = Router();

  router.get('/robots.txt', (_req, res) => {
    if (env.DEPLOY_ENV === 'dev') {
      res.set('Cache-Control', CACHE).type('text/plain').send('User-agent: *\nDisallow: /\n');
      return;
    }
    res
      .set('Cache-Control', CACHE)
      .type('text/plain')
      .send(
        AI_CRAWLERS_BLOCK +
          `User-agent: *\nAllow: /\nDisallow: /account\nDisallow: /api/\n\nSitemap: ${base}/sitemap.xml\n`,
      );
  });

  router.get('/sitemap.xml', async (_req, res) => {
    const cached = await deps.redis.get(SITEMAP_KEY);
    if (cached) {
      res.set('Cache-Control', CACHE).type('application/xml').send(cached);
      return;
    }
    const gameRows = await db
      .select({
        id: games.id,
        updatedAt: games.updatedAt,
        systemSlug: gameSystems.slug,
        format: games.format,
        city: games.city,
      })
      .from(games)
      .leftJoin(gameSystems, eq(gameSystems.id, games.systemId))
      .where(
        and(
          inArray(games.status, ['recruiting', 'started']),
          eq(games.ageRating, 'none'),
          listedGamePredicate(new Date()),
        ),
      )
      .orderBy(asc(games.id))
      .limit(SITEMAP_LIMIT);
    const userRows = await db
      .select({ publicId: users.publicId, updatedAt: users.updatedAt })
      .from(users)
      .where(and(eq(users.status, 'active'), eq(users.isBanned, false)))
      .orderBy(asc(users.id))
      .limit(SITEMAP_LIMIT);
    const entry = (path: string, updatedAt?: Date) =>
      `<url><loc>${escapeHtml(`${base}${path}`)}</loc>${
        updatedAt ? `<lastmod>${updatedAt.toISOString()}</lastmod>` : ''
      }</url>`;
    const urls = [
      entry(''),
      entry('/about'),
      entry('/terms'),
      entry('/privacy'),
      // «Підтримати» (План 71) — лише коли задано сторінку «Бази»; до того сторінки немає.
      ...(SUPPORT_URL ? [entry('/support')] : []),
      entry(SPONSORS_PATH),
      // «Новачку» (План 73): огляд і розділи; /systems і /time — публічні довідкові сторінки.
      ...NEWCOMERS_PATHS.map((p) => entry(p)),
      entry('/systems'),
      entry('/time'),
      entry(SPONSORS_LIST_PATH),
      // Добірки (план кампанії, п. 18): сталі — завжди; системи й міста — лише з відкритими іграми.
      ...LANDING_FIXED.map((p) => entry(`/games/${p}`)),
      ...[...new Set(gameRows.map((g) => g.systemSlug).filter((x): x is string => !!x))]
        .sort()
        .map((slug) => entry(`/games/system/${slug}`)),
      ...[
        ...new Set(
          gameRows
            .filter((g) => g.format === 'offline' && g.city)
            .map((g) => landingCityByName(g.city!)?.slug)
            .filter((x): x is string => !!x),
        ),
      ]
        .sort()
        .map((slug) => entry(`/games/city/${slug}`)),
      ...gameRows.map((g) => entry(`/games/${g.id}`, g.updatedAt)),
      ...userRows.map((u) => entry(`/users/${u.publicId}`, u.updatedAt)),
    ];
    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`;
    await deps.redis.set(SITEMAP_KEY, xml, 'EX', SITEMAP_TTL_SEC);
    res.set('Cache-Control', CACHE).type('application/xml').send(xml);
  });

  return router;
}

const NO_CATALOG_REFS = { contentWarningIds: [], lineWarningIds: [], veilWarningIds: [] };
/** Готовий PNG картки гри в Redis: ключ — хеш SVG, тож зміна гри (і місць) дає нову картинку. */
const OG_IMAGE_TTL_SEC = 86_400;
/** Обкладинка не завантажилася — картка без неї тримається в кеші лише стільки. */
const COVER_RETRY_TTL_SEC = 600;
const ogImageKey = (hash: string) => `og:img:v1:${hash}`;

/** Публічний вид гри, що набирає, для картинки прев'ю; інакше `null` (вікова, закрита, прихована). */
async function openGameView(deps: AppDeps, id: number, now: Date): Promise<PublicGameDto | null> {
  const [l] = await loadGames(deps, eq(games.id, id));
  if (!l) return null;
  const g = l.row;
  const open =
    (g.status === 'recruiting' || g.status === 'started') &&
    g.ageRating === 'none' &&
    isOpenByDate(g, now);
  if (!open) return null;
  const view = toGameView(toGameDto(l, NO_CATALOG_REFS, now), g.gmUserId, null, false, now);
  return view && !isRestrictedGame(view) ? (view as PublicGameDto) : null;
}

/**
 * Вміст картки гри і його короткий хеш (ключ кешу й `?v=` в адресі картинки). Хеш — від тексту
 * картки, а не від SVG: малювати (і міряти текст) треба лише тоді, коли картинки ще немає в кеші.
 */
function cardOf(view: PublicGameDto, base: string): { card: GameCard; host: string; hash: string } {
  const card = gameCard(view);
  const host = new URL(base).host;
  // Обкладинка — тло картки: нова обкладинка дає нову картинку.
  const hash = createHash('sha256')
    .update(JSON.stringify([card, host, view.id, view.coverUrl ?? null]))
    .digest('hex')
    .slice(0, 16);
  return { card, host, hash };
}

/**
 * Картка профілю для прев'ю: лише активний незаблокований користувач, вид гостя (з його
 * приватністю); інакше `null`. Хеш — від тексту картки.
 */
async function profileCardOf(
  deps: AppDeps,
  publicId: string,
  base: string,
  knownHead?: Awaited<ReturnType<typeof getPublicProfileHead>>,
): Promise<{ svg: () => string; hash: string } | null> {
  if (!/^[a-z0-9]{1,20}$/.test(publicId)) return null;
  const head = knownHead ?? (await getPublicProfileHead(deps, publicId));
  if (!head || head.status !== 'active' || head.isBanned) return null;
  const host = new URL(base).host;
  // Повний профіль важкий (рейтинги, списки ігор): текст картки кешуємо на 5 хв.
  const key = `og:usercard:v1:${publicId}`;
  let card: ProfileCard | null = null;
  const cached = await deps.redis.get(key);
  if (cached) card = JSON.parse(cached) as ProfileCard;
  if (!card) {
    card = profileCard(await getPublicProfile(deps, publicId, null));
    await deps.redis.set(key, JSON.stringify(card), 'EX', 300);
  }
  const hash = createHash('sha256')
    .update(JSON.stringify([card, host, publicId]))
    .digest('hex')
    .slice(0, 16);
  const c = card;
  return { svg: () => profileCardSvg(c, host), hash };
}

/**
 * Картка опитування «Спільний час»: назва, дні, скільки відповіли, найкращий поки час (без
 * імен). Невідоме чи стерте — `null`. Хеш — від тексту картки (нова відповідь — нова картинка).
 */
async function timeCardOf(
  deps: AppDeps,
  token: string,
  base: string,
): Promise<{ title: string; svg: () => string; hash: string } | null> {
  if (!/^[A-Za-z0-9_-]{16}$/.test(token)) return null;
  // Лише «немає такого» — загальна картка; збій бази — помилка (не кешована загальна картка).
  const poll = await getTimePoll(deps, token).catch((e: unknown) => {
    if (e instanceof AppError && e.status === 404) return null;
    throw e;
  });
  if (!poll) return null;
  const card = timeCard(poll);
  const host = new URL(base).host;
  const hash = createHash('sha256')
    .update(JSON.stringify([card, host, token]))
    .digest('hex')
    .slice(0, 16);
  return { title: card.title, svg: () => timeCardSvg(card, host), hash };
}

/**
 * Картинка прев'ю гри (`/api/og/games/:id/image.png`): без cookie, CSRF і сесії — щоб її могли
 * кешувати Cloudflare і боти; під загальним лімітом.
 */
export function ogImageRouter(deps: AppDeps, limit: RequestHandler): Router {
  const base = deps.env.PUBLIC_BASE_URL.replace(/\/+$/, '');
  const router = Router();

  /** PNG з кешу Redis (ключ — вид картинки й хеш вмісту) або щойно намальований (`svg()`). */
  const cachedPng = async (kind: string, hash: string, svg: () => string): Promise<Buffer> => {
    const key = ogImageKey(`${kind}:${hash}`);
    let png = await deps.redis.getBuffer(key);
    if (!png) {
      png = renderPng(svg());
      await deps.redis.set(key, png, 'EX', OG_IMAGE_TTL_SEC);
    }
    return png;
  };
  /**
   * Картинка гри з кешу або щойно намальована з обкладинкою як тлом. Обкладинку не вдалося
   * завантажити чи намалювати — картка на дошці, у кеші ненадовго (спробувати знову згодом).
   */
  const gamePng = async (
    kind: string,
    view: PublicGameDto,
    draw: (card: GameCard, host: string, cover: CoverData | null) => string,
  ): Promise<Buffer> => {
    const { card, host, hash } = cardOf(view, base);
    const key = ogImageKey(`${kind}:${hash}`);
    const hit = await deps.redis.getBuffer(key);
    if (hit) return hit;
    let cover = view.coverUrl
      ? await (deps.coverLoader ?? defaultCoverLoader)(view.coverUrl)
      : null;
    let png: Buffer;
    try {
      png = renderPng(draw(card, host, cover));
    } catch {
      cover = null;
      png = renderPng(draw(card, host, null));
    }
    const ttl = view.coverUrl && !cover ? COVER_RETRY_TTL_SEC : OG_IMAGE_TTL_SEC;
    await deps.redis.set(key, png, 'EX', ttl);
    return png;
  };
  const gameId = (raw: unknown): number => (/^\d{1,15}$/.test(String(raw)) ? Number(raw) : NaN);

  router.get('/api/og/games/:id/image.png', limit, async (req, res) => {
    const id = gameId(req.params.id);
    const view = Number.isSafeInteger(id) ? await openGameView(deps, id, new Date()) : null;
    if (!view) {
      res.status(404).end();
      return;
    }
    const png = await gamePng('og', view, (card, host, cover) => gameCardSvg(card, host, cover));
    res.set('Cache-Control', CACHE).type('png').send(png);
  });

  // Картинка для сторіз (1080×1920): та сама гра, що й у прев'ю; кнопка «Картинка для сторіз».
  router.get('/api/og/games/:id/story.png', limit, async (req, res) => {
    const id = gameId(req.params.id);
    const view = Number.isSafeInteger(id) ? await openGameView(deps, id, new Date()) : null;
    if (!view) {
      res.status(404).end();
      return;
    }
    const png = await gamePng('story', view, (card, host, cover) =>
      gameStorySvg(card, host, `/games/${view.id}`, cover),
    );
    res.set('Cache-Control', CACHE).type('png').send(png);
  });

  // «Гра тижня» (1080×1350) для каналу й стрічки Instagram: кнопка на сторінці добірки в адмінці.
  router.get('/api/og/games/:id/week.png', limit, async (req, res) => {
    const id = gameId(req.params.id);
    // Лише гра з публічних списків: приховану майстром із пошуку в добірки не беремо.
    const [listed] = Number.isSafeInteger(id)
      ? await deps.db
          .select({ id: games.id })
          .from(games)
          .where(and(eq(games.id, id), listedGamePredicate(new Date())))
      : [];
    const view = listed ? await openGameView(deps, id, new Date()) : null;
    if (!view) {
      res.status(404).end();
      return;
    }
    const png = await gamePng('week', view, (card, host, cover) =>
      weekGameSvg(card, host, `/games/${view.id}`, cover),
    );
    res.set('Cache-Control', CACHE).type('png').send(png);
  });

  // Картка профілю (1200×630): нік, місто, рейтинг майстра, «Радий новачкам», «Набирає гравців».
  router.get('/api/og/users/:publicId/image.png', limit, async (req, res) => {
    const p = await profileCardOf(deps, String(req.params.publicId), base);
    if (!p) {
      res.status(404).end();
      return;
    }
    const png = await cachedPng('user', p.hash, p.svg);
    res.set('Cache-Control', CACHE).type('png').send(png);
  });

  // Картка опитування «Спільний час» (1200×630).
  router.get('/api/og/time/:token/image.png', limit, async (req, res) => {
    const t = await timeCardOf(deps, String(req.params.token), base);
    if (!t) {
      res.status(404).end();
      return;
    }
    const png = await cachedPng('time', t.hash, t.svg);
    res.set('Cache-Control', 'public, max-age=300').type('png').send(png);
  });

  // Картки сторінок (головна, «Спільний час», «Новачку»): статичні, у пам'яті процесу.
  router.get('/api/og/site/:kind.png', limit, (req, res) => {
    const kind = String(req.params.kind);
    if (!(SITE_CARDS as readonly string[]).includes(kind)) {
      res.status(404).end();
      return;
    }
    res
      .set('Cache-Control', CACHE)
      .type('png')
      .send(siteCardPng(kind as SiteCardKind, new URL(base).host));
  });

  return router;
}

/** `/api/og/*` — мінімальні HTML-документи для ботів прев'ю посилань. */
export function ogRouter(deps: AppDeps): Router {
  const { db, env } = deps;
  const base = env.PUBLIC_BASE_URL.replace(/\/+$/, '');
  const router = Router();

  router.get('/sponsors', (_req, res) => {
    res.set('Cache-Control', CACHE);
    sendHtml(
      res,
      renderOg({
        title: SPONSORS_TITLE,
        url: `${base}${SPONSORS_PATH}`,
        type: 'website',
        description: SPONSORS_DESCRIPTION,
        image: `${base}${SPONSORS_OG_IMAGE_PATH}`,
        imageWidth: 1200,
        imageHeight: 630,
        imageAlt: SPONSORS_OG_IMAGE_ALT,
        // Тестовий сервер не індексується, як і решта сторінок там.
        noindex: env.DEPLOY_ENV === 'dev',
      }),
    );
  });

  router.get('/sponsors-list', (_req, res) => {
    res.set('Cache-Control', CACHE);
    sendHtml(
      res,
      renderOg({
        title: SPONSORS_LIST_TITLE,
        url: `${base}${SPONSORS_LIST_PATH}`,
        type: 'website',
        description: SPONSORS_LIST_DESCRIPTION,
        image: `${base}${SPONSORS_OG_IMAGE_PATH}`,
        imageWidth: 1200,
        imageHeight: 630,
        imageAlt: SPONSORS_OG_IMAGE_ALT,
        noindex: env.DEPLOY_ENV === 'dev',
      }),
    );
  });

  // Опитування «Спільний час»: назва й стан у прев'ю чату (посилання й так у тих, хто в чаті);
  // без індексації. Невідоме чи стерте — загальна картка «Спільного часу».
  router.get('/time/:token', async (req, res) => {
    const token = String(req.params.token);
    const t = await timeCardOf(deps, token, base);
    if (!t) {
      res.set('Cache-Control', CACHE);
      sendHtml(res, siteHtml('time'));
      return;
    }
    res.set('Cache-Control', 'public, max-age=300');
    sendHtml(
      res,
      renderOg({
        title: `${t.title} — Спільний час`,
        url: `${base}/time/${token}`,
        type: 'website',
        description:
          'Відмітьте години, коли можете, — найкращий час для всієї компанії видно одразу. Без реєстрації.',
        image: `${base}/api/og/time/${token}/image.png?v=${t.hash}`,
        imageWidth: OG_WIDTH,
        imageHeight: OG_HEIGHT,
        imageAlt: `Опитування «${t.title}»: коли всім зручно`,
        noindex: true,
      }),
    );
  });

  /** HTML картки сторінки (головна, «Спільний час», «Новачку»). */
  const siteHtml = (kind: SiteCardKind): string => {
    const t = SITE_CARD_TEXT[kind];
    return renderOg({
      title: t.title,
      // Без og:url: картка стоїть і на /newcomers/<розділ>, /games/<добірка> — Facebook вважав би
      // канонічною загальну сторінку й вів би туди.
      type: 'website',
      description: t.description,
      image: `${base}/api/og/site/${kind}.png`,
      imageWidth: OG_WIDTH,
      imageHeight: OG_HEIGHT,
      imageAlt: t.alt,
      noindex: env.DEPLOY_ENV === 'dev',
    });
  };

  router.get('/site/:kind', (req, res) => {
    const kind = String(req.params.kind);
    if (!(SITE_CARDS as readonly string[]).includes(kind)) {
      sendHtml(res, neutral(`${base}/`), 404);
      return;
    }
    res.set('Cache-Control', CACHE);
    sendHtml(res, siteHtml(kind as SiteCardKind));
  });

  router.get('/games/:id', async (req, res) => {
    const id = /^\d{1,15}$/.test(req.params.id) ? Number(req.params.id) : NaN;
    const [g] = Number.isSafeInteger(id)
      ? await db.select().from(games).where(eq(games.id, id))
      : [];
    if (!g) {
      sendHtml(res, neutral(`${base}/games`), 404);
      return;
    }
    const open =
      (g.status === 'recruiting' || g.status === 'started') &&
      g.ageRating === 'none' &&
      isOpenByDate(g, new Date());
    if (!open) {
      sendHtml(res, neutral(`${base}/games/${g.id}`));
      return;
    }
    // Завжди наша картка гри; обкладинка майстра (якщо є) — її тло.
    const view = await openGameView(deps, g.id, new Date());
    const card = view ? cardOf(view, base) : null;
    sendHtml(
      res,
      renderOg({
        title: g.title,
        url: `${base}/games/${g.id}`,
        type: 'website',
        description: truncateDescription(g.description) || undefined,
        ...(card
          ? {
              image: `${base}/api/og/games/${g.id}/image.png?v=${card.hash}`,
              imageWidth: OG_WIDTH,
              imageHeight: OG_HEIGHT,
              imageAlt: `Оголошення про набір гравців: ${g.title}`,
            }
          : g.coverUrl
            ? { image: g.coverUrl }
            : {}),
        // «Мертва» чи прихована з пошуку гра: прев'ю посилання лишається, але без індексації.
        noindex: g.deadAt !== null || g.unlisted,
      }),
    );
  });

  router.get('/users/:publicId', async (req, res) => {
    const publicId = req.params.publicId;
    const url = `${base}/users/${encodeURIComponent(publicId)}`;
    const profile = await getPublicProfileHead(deps, publicId);
    if (!profile) {
      sendHtml(res, neutral(`${base}/`), 404);
      return;
    }
    if (profile.status === 'deleted' || profile.isBanned) {
      sendHtml(res, neutral(url));
      return;
    }
    // Згенерована картка профілю замість маленької аватарки (лише на https: інакше og:image немає).
    const card = base.startsWith('https://')
      ? await profileCardOf(deps, publicId, base, profile)
      : null;
    sendHtml(
      res,
      renderOg({
        title: profile.nickname ?? 'Профіль',
        url,
        type: 'profile',
        description: profile.bio ? truncateDescription(profile.bio) : undefined,
        ...(card
          ? {
              image: `${base}/api/og/users/${encodeURIComponent(publicId)}/image.png?v=${card.hash}`,
              imageWidth: OG_WIDTH,
              imageHeight: OG_HEIGHT,
              imageAlt: `Профіль на НРІ Асистенті: ${profile.nickname ?? ''}`,
            }
          : { image: profile.avatarUrl }),
      }),
    );
  });

  return router;
}
