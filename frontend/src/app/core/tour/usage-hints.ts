import { Injectable, signal } from '@angular/core';

/** Підказки, що зникають, щойно людина вперше скористалася можливістю. */
export type UsageHint = 'exclude';

const KEY = 'nri.hints.done';

function read(): ReadonlySet<UsageHint> {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return new Set(Array.isArray(raw) ? (raw.filter((x) => x === 'exclude') as UsageHint[]) : []);
  } catch {
    return new Set();
  }
}

/**
 * Одноразові підказки до можливостей (План 59: «натисніть ще раз, щоб виключити»). Показуються,
 * доки людина вперше не скористається можливістю, — після цього ніде. Пам'ятає браузер
 * (`localStorage`: працює й для гостей); «Скинути навчання» повертає їх (`reset`).
 */
@Injectable({ providedIn: 'root' })
export class UsageHints {
  private readonly done = signal(read());

  /** Чи ще показувати підказку. */
  shows(hint: UsageHint): boolean {
    return !this.done().has(hint);
  }

  /** Людина скористалася можливістю — підказка більше не з'являється. */
  used(hint: UsageHint): void {
    if (this.done().has(hint)) return;
    const next = new Set(this.done()).add(hint);
    this.done.set(next);
    try {
      localStorage.setItem(KEY, JSON.stringify([...next]));
    } catch {
      // Сховище недоступне — підказка зникне до перезавантаження.
    }
  }

  /** Скинути навчання: підказки знову показуються. */
  reset(): void {
    this.done.set(new Set());
    try {
      localStorage.removeItem(KEY);
    } catch {
      // Немає сховища — нема чого стирати.
    }
  }
}
