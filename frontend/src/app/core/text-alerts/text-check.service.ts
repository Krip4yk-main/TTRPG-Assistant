import { Injectable, computed, inject } from '@angular/core';
import { TEXT_CHECK_MAX } from '@nri/shared';
import { type Observable, catchError, map, of, tap } from 'rxjs';
import { toApiError } from '../api/api-error';
import { AuthStore } from '../auth/auth.store';
import { TextAlertsApi } from './text-alerts.api';

/** Пауза запитів після 429, мс. */
export const TEXT_CHECK_PAUSE_MS = 5 * 60_000;
/** Найбільше запам'ятованих відповідей. */
const CACHE_MAX = 50;

/**
 * Перевірка тексту до збереження (`POST /api/text-check`): лише для того, хто ввійшов; помилки
 * мовчазні. Відповідь для того самого тексту пам'ятається, доки відкрито вкладку; «Закрити» діє
 * так само. 429 — пауза на 5 хв; 404 чи 501 (сервер такого ще не вміє) — до перезавантаження.
 */
@Injectable({ providedIn: 'root' })
export class TextCheckService {
  private readonly api = inject(TextAlertsApi);
  private readonly auth = inject(AuthStore);

  private readonly userId = computed(() => (this.auth.isActive() ? this.auth.me()!.id : null));
  /** Пам'ять вкладки; інший користувач починає з порожньої. */
  private readonly memory = computed(() => ({
    userId: this.userId(),
    closed: new Set<string>(),
    answers: new Map<string, boolean>(),
  }));
  private pausedUntil = 0;

  isClosed(text: string): boolean {
    return this.memory().closed.has(text);
  }

  close(text: string): void {
    this.memory().closed.add(text);
  }

  /**
   * Чи підозрілий текст; не перевірено (гість, порожньо, пауза, помилка) — `false`. Відписка
   * скасовує запит.
   */
  check(text: string): Observable<boolean> {
    if (this.userId() === null || !text) return of(false);
    const { answers } = this.memory();
    const known = answers.get(text);
    if (known !== undefined) return of(known);
    if (Date.now() < this.pausedUntil) return of(false);
    return this.api.check(text.slice(0, TEXT_CHECK_MAX)).pipe(
      map(({ suspect }) => suspect),
      tap((suspect) => {
        if (answers.size >= CACHE_MAX) answers.delete(answers.keys().next().value!);
        answers.set(text, suspect);
      }),
      catchError((err: unknown) => {
        const { status } = toApiError(err);
        if (status === 429) this.pausedUntil = Date.now() + TEXT_CHECK_PAUSE_MS;
        else if (status === 404 || status === 501) this.pausedUntil = Infinity;
        return of(false);
      }),
    );
  }
}
