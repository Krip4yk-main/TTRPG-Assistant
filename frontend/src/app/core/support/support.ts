import { Injectable, InjectionToken, signal } from '@angular/core';
import { SUPPORT_NUDGE_HIDE_DAYS, SUPPORT_URL } from '@nri/shared';

/** Сторінка «Підтримати» (monobank «База» проєкту); `null` — «Підтримати» ніде не показується. */
export const SUPPORT_PAGE_URL = new InjectionToken<string | null>('SUPPORT_PAGE_URL', {
  providedIn: 'root',
  factory: () => SUPPORT_URL,
});

const KEY = 'nri.support.hiddenUntil';
const DAY_MS = 86_400_000;

function read(): number {
  try {
    const raw = Number(localStorage.getItem(KEY));
    return Number.isFinite(raw) && raw > 0 ? raw : 0;
  } catch {
    return 0;
  }
}

/**
 * «Сховати» для рядка «Підтримати» на сторінці гри (План 71): ховає на
 * {@link SUPPORT_NUDGE_HIDE_DAYS} днів для всіх ігор, потім рядок може з'явитися знову.
 * Пам'ятає браузер (`localStorage`); зіпсований запис чи недоступне сховище — рядок видно.
 */
@Injectable({ providedIn: 'root' })
export class SupportNudgeStore {
  private readonly hiddenUntil = signal(read());

  /** Чи схований рядок на момент `now`. */
  hidden(now = Date.now()): boolean {
    return this.hiddenUntil() > now;
  }

  hide(now = Date.now()): void {
    const until = now + SUPPORT_NUDGE_HIDE_DAYS * DAY_MS;
    this.hiddenUntil.set(until);
    try {
      localStorage.setItem(KEY, String(until));
    } catch {
      // Сховище недоступне — рядок сховано до перезавантаження.
    }
  }
}
