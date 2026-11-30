import { DestroyRef, Injectable, computed, effect, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router } from '@angular/router';
import type { AcceptedLegalDoc } from '@nri/shared';
import { filter, firstValueFrom, map, startWith } from 'rxjs';
import { AuthApi } from '../auth/auth.api';
import { AuthStore } from '../auth/auth.store';

const KEY = 'nri.legal';

/** Що показати: `info` — нагадати, `accept` — попросити прийняти `docs`. */
export type LegalNotice =
  { kind: 'info' } | { kind: 'accept'; docs: readonly [AcceptedLegalDoc, ...AcceptedLegalDoc[]] };

/**
 * Плашка про умови й політику. Гість — щоразу, як відкрив сайт (закриття живе в пам'яті сторінки);
 * користувач — раз на сесію входу: закрите пам'ятає браузер (`localStorage`, з id людини) для всіх
 * вкладок, доки вона не вийде; неприйняті редакції — знову після наступного входу. На самих документах і до кінця реєстрації (там галочка) її немає.
 */
@Injectable({ providedIn: 'root' })
export class LegalNoticeStore {
  private readonly auth = inject(AuthStore);
  private readonly api = inject(AuthApi);
  private readonly router = inject(Router);

  /** Закрите цією людиною: сховище недоступне — лише до перезавантаження. */
  private readonly closed = signal(readClosed());
  /** На цій сторінці вже закрили: ні вхід, ні вихід нагадування не повертають. */
  private readonly dismissed = signal(false);
  private readonly url = toSignal(
    this.router.events.pipe(
      filter((e) => e instanceof NavigationEnd),
      map((e) => e.urlAfterRedirects),
      startWith(this.router.url),
    ),
    { requireSync: true },
  );

  readonly notice = computed<LegalNotice | null>(() => {
    if (!this.auth.ready() || /^\/(privacy|terms)(?=$|[?#])/.test(this.url())) return null;
    const me = this.auth.me();
    if (me && (me.status !== 'active' || this.closed() === keyOf(me))) return null;
    const [first, ...rest] = me?.legalPending ?? [];
    if (first) return { kind: 'accept', docs: [first, ...rest] };
    return this.dismissed() ? null : { kind: 'info' };
  });

  constructor() {
    // Закрили (чи вийшли) в іншій вкладці.
    const onStorage = (e: StorageEvent): void => {
      if (e.key === KEY || e.key === null) this.closed.set(readClosed());
    };
    window.addEventListener('storage', onStorage);
    inject(DestroyRef).onDestroy(() => window.removeEventListener('storage', onStorage));
    // Сесія входу скінчилась: наступний вхід нагадає знову.
    effect(() => {
      if (!this.auth.ready() || this.auth.me() || this.closed() === null) return;
      this.closed.set(null);
      try {
        localStorage.removeItem(KEY);
      } catch {
        // Сховище недоступне — нема чого прибирати.
      }
    });
  }

  /** «Зрозуміло» / «Пізніше»; також після реєстрації, де все щойно прийнято. */
  dismiss(): void {
    this.dismissed.set(true);
    const me = this.auth.me();
    if (!me) return;
    const key = keyOf(me);
    this.closed.set(key);
    try {
      localStorage.setItem(KEY, key);
    } catch {
      // Сховище недоступне — закрито до перезавантаження.
    }
  }

  /** «Приймаю»: підтверджує показані редакції; помилку кидає далі. */
  async accept(docs: readonly AcceptedLegalDoc[]): Promise<void> {
    const { LEGAL_DOCS } = await import('./legal-versions');
    for (const doc of docs) {
      const version = LEGAL_DOCS[doc];
      this.auth.setMe(await firstValueFrom(this.api.acceptLegal({ doc, version })));
    }
    this.dismiss();
  }
}

/** Хто закрив і що тоді лишалося неприйнятим: нова редакція покаже плашку знову. */
const keyOf = (me: { publicId: string; legalPending?: readonly string[] }): string =>
  [me.publicId, ...(me.legalPending ?? [])].join(':');

function readClosed(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}
