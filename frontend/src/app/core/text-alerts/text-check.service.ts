import { Injectable, computed, inject } from '@angular/core';
import { TEXT_CHECK_MAX } from '@nri/shared';
import { firstValueFrom } from 'rxjs';
import { AuthStore } from '../auth/auth.store';
import { TextAlertsApi } from './text-alerts.api';

/**
 * Перевірка тексту до збереження (`POST /api/text-check`): лише для того, хто ввійшов; помилки
 * мовчазні. «Закрити» діє для цього самого тексту, доки відкрито вкладку (ніде не зберігається).
 */
@Injectable({ providedIn: 'root' })
export class TextCheckService {
  private readonly api = inject(TextAlertsApi);
  private readonly auth = inject(AuthStore);

  private readonly userId = computed(() => (this.auth.isActive() ? this.auth.me()!.id : null));
  /** Закриті тексти; інший користувач у цій вкладці починає з порожнього. */
  private readonly closed = computed(() => ({ userId: this.userId(), texts: new Set<string>() }));

  isClosed(text: string): boolean {
    return this.closed().texts.has(text);
  }

  close(text: string): void {
    this.closed().texts.add(text);
  }

  /** `null` — не перевірено (гість, порожньо, помилка чи ліміт). */
  async check(text: string): Promise<boolean | null> {
    if (this.userId() === null || !text) return null;
    try {
      return (await firstValueFrom(this.api.check(text.slice(0, TEXT_CHECK_MAX)))).suspect;
    } catch {
      return null;
    }
  }
}
