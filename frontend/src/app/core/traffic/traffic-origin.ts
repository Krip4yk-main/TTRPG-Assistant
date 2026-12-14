import { DOCUMENT, Injectable, inject } from '@angular/core';
import { trafficSource, type TrafficSource } from '@nri/shared';

/**
 * Мітка, з якою людина повертається після входу через Google, Discord чи Telegram: застосунок
 * перезавантажується, а джерело ніде не зберігаємо. Окрема від `utm_source`, щоб те саме відкриття
 * не порахувалося двічі; `utm_*` — не параметр пошуку (див. `isSearchLink`).
 */
const VIA = 'utm_via';

/** Сайти, з яких переходять без мітки. Сторінки входу (accounts.google.com…) сюди не входять. */
const REFERRERS: readonly (readonly [RegExp, TrafficSource])[] = [
  [/^(www\.)?google\.[a-z.]+$|(^|\.)bing\.com$|(^|\.)duckduckgo\.com$/, 'search'],
  [/(^|\.)instagram\.com$/, 'ig'],
  [/(^|\.)threads\.(com|net)$/, 'threads'],
  [/(^|\.)tiktok\.com$/, 'tiktok'],
  [/(^|\.)youtube\.com$/, 'yt'],
  [/(^|\.)facebook\.com$/, 'fb'],
  [/^(t\.me|web\.telegram\.org)$/, 'tg'],
  [/^(t\.co|x\.com)$/, 'x'],
];

/** Джерело за сайтом-попередником; свій сайт і решта — `null`. */
export function referrerSource(referrer: string): TrafficSource | null {
  try {
    const host = new URL(referrer).hostname;
    return REFERRERS.find(([re]) => re.test(host))?.[1] ?? null;
  } catch {
    return null;
  }
}

/** Мітка з адреси — своя чи з вкладеного `returnTo` (форма завершення профілю після входу). */
function viaOf(params: URLSearchParams): TrafficSource | null {
  const own = params.get(VIA);
  if (own) return trafficSource(own);
  const nested = params.get('returnTo');
  if (!nested?.startsWith('/')) return null;
  const at = nested.indexOf('?');
  return at < 0 ? null : trafficSource(new URLSearchParams(nested.slice(at)).get(VIA));
}

/**
 * Звідки відкрили сайт (План 79). Живе лише в пам'яті сторінки: ні cookie, ні сховища браузера.
 * `visit` — це саме відкриття за посиланням, а не оновлення, «Назад» чи повернення після входу.
 */
@Injectable({ providedIn: 'root' })
export class TrafficOrigin {
  readonly source: TrafficSource | null;
  readonly visit: boolean;

  constructor() {
    const doc = inject(DOCUMENT);
    const params = new URLSearchParams(doc.location?.search ?? '');
    const via = viaOf(params);
    this.source = via ?? trafficSource(params.get('utm_source')) ?? referrerSource(doc.referrer);
    const [nav] = (doc.defaultView?.performance?.getEntriesByType?.('navigation') ??
      []) as PerformanceNavigationTiming[];
    this.visit = !via && this.source !== null && (nav?.type ?? 'navigate') === 'navigate';
  }

  /** Адреса повернення після зовнішнього входу — з міткою, якщо джерело відоме. */
  withVia(returnTo: string): string {
    if (!this.source) return returnTo;
    const [, path, query = '', hash = ''] = /^([^?#]*)(?:\?([^#]*))?(#.*)?$/s.exec(returnTo)!;
    const params = new URLSearchParams(query);
    params.delete('utm_source');
    params.set(VIA, this.source);
    return `${path}?${params.toString()}${hash}`;
  }
}
