import { Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { firstValueFrom, merge } from 'rxjs';
import type { MyTextAlertDto } from '@nri/shared';
import { toApiError } from '../api/api-error';
import { AuthStore } from '../auth/auth.store';
import { SocketService } from '../realtime/socket.service';
import { readClosedAlerts, writeClosedAlerts } from './closed-alerts-storage';
import { TextAlertsApi } from './text-alerts.api';
import { TextAlertsBus } from './text-alerts-bus';

/**
 * Мої чинні попередження про тексти (смуга під шапкою й розділ у налаштуваннях). Перечитуються
 * після збереження публічного тексту й перепідключення сокета; остання відповідь перемагає.
 * Закриті в смузі пам'ятаються в браузері за id: той самий текст — той самий id, змінений — новий.
 */
@Injectable({ providedIn: 'root' })
export class MyTextAlertsStore {
  private readonly api = inject(TextAlertsApi);
  private readonly auth = inject(AuthStore);

  private readonly _items = signal<readonly MyTextAlertDto[]>([]);
  private readonly closed = signal<ReadonlySet<number>>(new Set());
  private seq = 0;

  readonly items = this._items.asReadonly();
  /** Не закриті в смузі. */
  readonly visible = computed(() => this._items().filter((a) => !this.closed().has(a.id)));

  private readonly userId = computed(() => (this.auth.isActive() ? this.auth.me()!.id : null));

  constructor() {
    effect(() => {
      const id = this.userId();
      untracked(() => {
        this.seq++;
        this._items.set([]);
        this.closed.set(new Set(id === null ? [] : readClosedAlerts(id)));
        if (id !== null) void this.refresh();
      });
    });
    merge(inject(TextAlertsBus).saved$, inject(SocketService).connected$)
      .pipe(takeUntilDestroyed())
      .subscribe(() => void this.refresh());
  }

  /** Перечитати; помилка лишає наявний список. */
  async refresh(): Promise<void> {
    if (this.userId() === null) return;
    const seq = ++this.seq;
    try {
      const { items } = await firstValueFrom(this.api.mine());
      if (seq === this.seq) this._items.set(items);
    } catch {
      // Попередження — не головне на сторінці: спробуємо при наступній нагоді.
    }
  }

  /** Сховати в смузі всі чинні (у налаштуваннях вони лишаються). */
  closeAll(): void {
    const id = this.userId();
    if (id === null) return;
    const ids = this._items().map((a) => a.id);
    this.closed.set(new Set(ids));
    writeClosedAlerts(id, ids);
  }

  /** «Хибна тривога»: 404 — тривоги вже немає, тож теж прибираємо; інша помилка — далі. */
  async markFalse(id: number): Promise<void> {
    try {
      await firstValueFrom(this.api.falseAlarm(id));
    } catch (err) {
      if (toApiError(err).status !== 404) throw err;
    }
    this._items.update((list) => list.filter((a) => a.id !== id));
    // Відповідь, запитана до позначки, ще містила б цю тривогу — вона вже застаріла.
    void this.refresh();
  }
}
