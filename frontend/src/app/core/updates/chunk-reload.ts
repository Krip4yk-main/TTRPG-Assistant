import { InjectionToken, inject } from '@angular/core';
import type { NavigationError } from '@angular/router';

/**
 * Після випуску нової версії старі файли частин сайту (`chunk-*.js`) зникають із сервера. Вкладка,
 * відкрита до випуску, на переході просить старий файл, отримує 404 — і перехід мовчки не
 * відбувається, доки людина сама не оновить сторінку. Тут ловимо саме цю помилку й одразу
 * відкриваємо потрібну адресу повним завантаженням (свіжа версія сайту).
 */
const CHUNK_ERRORS = [
  /failed to fetch dynamically imported module/i, // Chrome, Edge
  /error loading dynamically imported module/i, // Firefox
  /importing a module script failed/i, // Safari
  /loading chunk [\w-]+ failed/i,
  /'text\/html' is not a valid javascript mime type/i,
];

/** Помилка завантаження частини сайту (а не помилка самої сторінки). */
export function isChunkLoadError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  return CHUNK_ERRORS.some((re) => re.test(message));
}

/** Ключ у sessionStorage: куди й коли вже перезавантажували (захист від нескінченного кола). */
export const CHUNK_RELOAD_KEY = 'nri:chunk-reload';
/** Повторно на ту саму адресу — не раніше ніж за стільки мс (інакше лишаємо помилку як є). */
export const CHUNK_RELOAD_GUARD_MS = 30_000;

/** Повне завантаження адреси (у тестах підміняється). */
export const PAGE_RELOAD = new InjectionToken<(url: string) => void>('PAGE_RELOAD', {
  providedIn: 'root',
  factory: () => (url: string) => window.location.assign(url),
});

/**
 * Обробник для `withNavigationErrorHandler`: помилка частини сайту → повне завантаження цільової
 * адреси (раз на 30 с для тієї самої адреси); інші помилки — як і раніше.
 */
export function reloadOnChunkError(error: NavigationError): void {
  if (!isChunkLoadError(error.error)) return;
  const reload = inject(PAGE_RELOAD);
  const now = Date.now();
  try {
    const last = JSON.parse(sessionStorage.getItem(CHUNK_RELOAD_KEY) ?? 'null') as {
      url?: string;
      at?: number;
    } | null;
    if (last?.url === error.url && typeof last.at === 'number') {
      if (now - last.at < CHUNK_RELOAD_GUARD_MS) return;
    }
    sessionStorage.setItem(CHUNK_RELOAD_KEY, JSON.stringify({ url: error.url, at: now }));
  } catch {
    // Без sessionStorage (приватний режим тощо) — однаково пробуємо один раз.
  }
  reload(error.url);
}
