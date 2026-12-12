import { Semaphore } from '../lib/semaphore.js';
import { assertFetchableUrl, createSafeGet, type SafeGet } from '../http/safe-fetch.js';
import { IMAGE_MAX_BYTES, IMAGE_MAX_REDIRECTS } from '../http/image-url.js';

/** Обкладинка для фону картки: тип і вміст (base64) для `data:`-адреси в SVG. */
export interface CoverImage {
  mime: string;
  base64: string;
}

/** Завантажує обкладинку гри; будь-яка невдача — `null` (картка без фону). */
export type CoverLoader = (url: string) => Promise<CoverImage | null>;

/** Формати, які вміє намалювати resvg (AVIF — ні). */
export const COVER_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
const COVER_TIMEOUT_MS = 4_000;
/** Одночасних завантажень обкладинок на процес. */
const COVER_SLOTS = 4;
const COVER_SLOT_WAIT_MS = 5_000;

const typeOf = (raw: unknown): string =>
  String(raw ?? '')
    .split(';')[0]!
    .trim()
    .toLowerCase();

/**
 * Обкладинка за посиланням майстра — так само безпечно, як і перевірка під час збереження: лише
 * https, захист від SSRF, до 3 перенаправлень, до 5 МБ, дедлайн 4 с, лише картинки.
 */
export function createCoverLoader(get?: SafeGet): CoverLoader {
  const fetchCover =
    get ??
    createSafeGet({
      timeoutMs: COVER_TIMEOUT_MS,
      maxBytes: IMAGE_MAX_BYTES,
      maxRedirects: IMAGE_MAX_REDIRECTS,
      userAgent: 'NRI-Assistant-Images/1.0',
      accept: COVER_TYPES.join(', '),
      acceptHeaders: (h) => COVER_TYPES.includes(typeOf(h['content-type'])),
      body: 'buffer',
    });
  const slots = new Semaphore(COVER_SLOTS);
  return async (raw) => {
    const release = await slots.acquire(COVER_SLOT_WAIT_MS);
    if (!release) return null;
    try {
      const url = new URL(raw);
      assertFetchableUrl(url, {});
      const { headers, body } = await fetchCover(url);
      const mime = typeOf(headers['content-type']);
      if (!body?.length || !COVER_TYPES.includes(mime)) return null;
      return { mime, base64: body.toString('base64') };
    } catch {
      return null;
    } finally {
      release();
    }
  };
}

export const defaultCoverLoader = createCoverLoader();
