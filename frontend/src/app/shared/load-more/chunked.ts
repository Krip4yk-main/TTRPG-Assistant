import { type Signal, computed, signal } from '@angular/core';

/** Скільки записів показуємо за раз, коли список уже весь на сторінці. */
export const CHUNK_SIZE = 30;

/**
 * Показ частинами без запитів до сервера (План 77): список уже завантажено цілим (важливий чи
 * часто потрібний), а на сторінці — перші `size`, далі ще по `size` (`more()`, разом із
 * `nri-load-more`). Пошук і фільтри працюють по всьому `source`; нові умови — `reset()`.
 */
export class Chunked<T> {
  private readonly limit: ReturnType<typeof signal<number>>;
  readonly shown: Signal<readonly T[]>;
  readonly hasMore: Signal<boolean>;

  constructor(
    source: Signal<readonly T[]>,
    private readonly size = CHUNK_SIZE,
  ) {
    this.limit = signal(size);
    this.shown = computed(() => source().slice(0, this.limit()));
    this.hasMore = computed(() => source().length > this.limit());
  }

  more(): void {
    this.limit.update((n) => n + this.size);
  }

  reset(): void {
    this.limit.set(this.size);
  }
}
