import { DestroyRef, Injectable, computed, effect, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router } from '@angular/router';
import { filter, map, startWith } from 'rxjs';
import { runtimeConfig } from '../../../environments/runtime-config';
import { AuthStore } from '../auth/auth.store';

export const UPDATES_SEEN_KEY = 'nri.updates';

/**
 * Плашка «Сайт оновлено»: раз на кожну нову `MAJOR.MINOR` (саме для них є записи на `/updates`,
 * виправлення PATCH її не показують). Останню побачену версію пам'ятає браузер. Новому гостю
 * порівнювати нема з чим — для нього теперішня версія відразу вважається побаченою; людина з
 * акаунтом без запису в браузері була тут раніше, ніж з'явилася плашка, — їй показуємо.
 */
@Injectable({ providedIn: 'root' })
export class UpdateNoticeStore {
  private readonly auth = inject(AuthStore);
  private readonly current = runtimeConfig.version.split('.').slice(0, 2).join('.');
  private readonly seen = signal(readSeen());
  private readonly onUpdatesPage = toSignal(
    inject(Router).events.pipe(
      filter((e) => e instanceof NavigationEnd),
      map((e) => e.urlAfterRedirects),
      startWith(inject(Router).url),
      map((url) => /^\/updates(?=$|[?#])/.test(url)),
    ),
    { requireSync: true },
  );

  /** Нова версія, про яку ще не сказали; `null` — плашки немає. */
  readonly version = computed<string | null>(() => {
    const seen = this.seen();
    if (!this.auth.ready() || seen === undefined || this.onUpdatesPage()) return null;
    const me = this.auth.me();
    if (me && me.status !== 'active') return null;
    const fresh = seen === null ? !!me : isNewer(this.current, seen);
    return fresh ? this.current : null;
  });

  constructor() {
    const onStorage = (e: StorageEvent): void => {
      if (e.key === UPDATES_SEEN_KEY || e.key === null) this.seen.set(readSeen());
    };
    window.addEventListener('storage', onStorage);
    inject(DestroyRef).onDestroy(() => window.removeEventListener('storage', onStorage));
    effect(() => {
      const newGuest = this.auth.ready() && !this.auth.me() && this.seen() === null;
      if (newGuest || (this.onUpdatesPage() && this.seen() !== this.current)) this.markSeen();
    });
  }

  markSeen(): void {
    try {
      localStorage.setItem(UPDATES_SEEN_KEY, this.current);
    } catch {
      // Сховище недоступне — сховано до перезавантаження.
    }
    this.seen.set(this.current);
  }
}

function isNewer(a: string, b: string): boolean {
  const [a1 = 0, a2 = 0] = a.split('.').map(Number);
  const [b1 = 0, b2 = 0] = b.split('.').map(Number);
  return a1 > b1 || (a1 === b1 && a2 > b2);
}

/** `null` — запису ще немає; `undefined` — сховище недоступне (плашку не запам'ятати, тож її немає). */
function readSeen(): string | null | undefined {
  try {
    const raw = localStorage.getItem(UPDATES_SEEN_KEY);
    return raw && /^\d+\.\d+$/.test(raw) ? raw : null;
  } catch {
    return undefined;
  }
}
