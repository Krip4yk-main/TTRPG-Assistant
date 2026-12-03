import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import {
  MatAutocompleteModule,
  MatAutocompleteTrigger,
  type MatAutocompleteSelectedEvent,
} from '@angular/material/autocomplete';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { TranslatePipe } from '@ngx-translate/core';
import { SEARCH_GMS_MAX, type SearchFiltersInput, type SearchGmDto } from '@nri/shared';
import type { Subscription } from 'rxjs';
import { GamesApi } from '../../../core/games/games.api';
import { GmRating } from '../../ratings/gm-rating/gm-rating';
import { UsageHints } from '../../../core/tour/usage-hints';

/** Пауза після введення перед запитом списку. */
export const GM_DEBOUNCE_MS = 300;
/** Скільки порожніх сторінок з курсором довантажувати автоматично. */
const MAX_AUTO_CONTINUE = 2;

/** Значення варіанта «Показати ще» (у `publicId` майстрів такого не буває). */
const MORE = '';

function errorKey(err: unknown): string {
  const status = err instanceof HttpErrorResponse ? err.status : 0;
  if (status === 429) return 'errors.RATE_LIMITED';
  // Сервер старої версії ще не має списку майстрів.
  return status === 404 ? 'search.filters.gms.unavailable' : 'search.filters.gms.loadError';
}

/**
 * Фільтр за майстрами: поле з пошуком за ніком (майстри ігор, які глядач знайде за рештою
 * фільтрів) і вибрані майстри під ним. Вибраного, кого вибрати вже не можна, сторінка прибирає за
 * подією `vanished` — з поясненням; майстер без відкритих ігор лишається з позначкою.
 */
@Component({
  selector: 'nri-gm-filter',
  imports: [
    MatAutocompleteModule,
    MatButtonModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    TranslatePipe,
    GmRating,
  ],
  templateUrl: './gm-filter.html',
  styleUrl: './gm-filter.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class GmFilter {
  private readonly api = inject(GamesApi);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  private readonly hints = inject(UsageHints);

  readonly selected = input.required<readonly string[]>();
  /** «Крім цих майстрів» (План 59): плашка перемикається «лише» ↔ «крім» кліком по імені. */
  readonly excluded = input<readonly string[]>([]);
  readonly excludedChanged = output<string[]>();
  /** Тіло поточного пошуку: список звужується за рештою фільтрів. */
  readonly request = input<SearchFiltersInput | null>(null);
  readonly changed = output<string[]>();
  /** Вибрані, яких більше не можна вибрати. */
  readonly vanished = output<string[]>();

  protected readonly max = SEARCH_GMS_MAX;
  protected readonly more = MORE;
  protected readonly brokenAvatars = signal<ReadonlySet<string>>(new Set());

  /** Підписи вибраних; без підпису — ще вантажиться або не вдалося. */
  private readonly labels = signal<ReadonlyMap<string, SearchGmDto>>(new Map());
  protected readonly labelsError = signal<string | null>(null);
  protected readonly chips = computed(() => [
    ...this.selected().map((publicId) => ({
      publicId,
      excluded: false,
      gm: this.labels().get(publicId) ?? null,
    })),
    ...this.excluded().map((publicId) => ({
      publicId,
      excluded: true,
      gm: this.labels().get(publicId) ?? null,
    })),
  ]);
  protected readonly full = computed(() => this.selected().length >= SEARCH_GMS_MAX);

  private readonly found = signal<readonly SearchGmDto[]>([]);
  private readonly nextCursor = signal<string | null>(null);
  protected readonly state = signal<'idle' | 'loading' | 'loadingMore' | 'ready'>('idle');
  protected readonly error = signal<string | null>(null);
  protected readonly options = computed(() =>
    this.found().filter(
      (g) => !this.selected().includes(g.publicId) && !this.excluded().includes(g.publicId),
    ),
  );
  protected readonly hasMore = computed(() => this.nextCursor() !== null);
  protected readonly none = computed(
    () => this.state() === 'ready' && !this.options().length && !this.hasMore(),
  );

  private readonly trigger = viewChild(MatAutocompleteTrigger);
  private readonly field = viewChild<ElementRef<HTMLInputElement>>('field');
  private query = '';
  /** Щойно вибрано майстра, після якого місць немає. */
  private pickedLast = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private listSub: Subscription | null = null;
  private labelsSub: Subscription | null = null;

  constructor() {
    effect(() => {
      const all = [...this.selected(), ...this.excluded()];
      untracked(() => this.loadLabels(all));
    });
    // Решта фільтрів змінилась — знайдене вже не про них; поле у фокусі лишається з живим списком.
    effect(() => {
      this.request();
      untracked(() => {
        this.resetList();
        if (this.fieldFocused()) this.ensureList();
      });
    });
    // Вибрано останнього можливого: поле вимикається — фокус на його кнопку, а не в нікуди.
    effect(() => {
      if (!this.full() || !this.pickedLast) return;
      this.pickedLast = false;
      afterNextRender(
        () =>
          this.host.nativeElement.querySelector<HTMLElement>('li:last-child .chip-remove')?.focus(),
        { injector: this.injector },
      );
    });
    inject(DestroyRef).onDestroy(() => {
      this.cancelList();
      this.labelsSub?.unsubscribe();
    });
  }

  protected retryLabels(): void {
    this.loadLabels([...this.selected(), ...this.excluded()]);
  }

  /**
   * Підписи — без решти фільтрів: «немає відкритих ігор» означає зовсім, а не за цим пошуком.
   * Відповідь не застосовується до вибору, який тим часом змінився.
   */
  private loadLabels(selected: readonly string[]): void {
    this.labelsSub?.unsubscribe();
    this.labelsError.set(null);
    const unknown = selected.filter((id) => !this.labels().has(id));
    if (!unknown.length) return;
    this.labelsSub = this.api.searchGms({ filters: {}, publicIds: unknown }).subscribe({
      next: ({ items }) => {
        this.remember(items);
        const gone = unknown.filter((id) => !this.labels().has(id));
        if (gone.length) this.vanished.emit(gone);
      },
      error: (err: unknown) => this.labelsError.set(errorKey(err)),
    });
  }

  private remember(items: readonly SearchGmDto[]): void {
    this.labels.update((map) => new Map([...map, ...items.map((g) => [g.publicId, g] as const)]));
  }

  /** Фокус, клік чи ↓ у полі: списку ще (або вже) немає — запитуємо. */
  protected ensureList(): void {
    if (this.state() === 'idle' && !this.full()) this.schedule(this.query);
  }

  private fieldFocused(): boolean {
    const field = this.field()?.nativeElement;
    return !!field && field.ownerDocument.activeElement === field;
  }

  protected onInput(event: Event): void {
    this.schedule((event.target as HTMLInputElement).value.trim());
  }

  /** Новий запит: застарілий скасовується одразу, новий — після паузи. */
  private schedule(query: string): void {
    this.cancelList();
    this.query = query;
    this.nextCursor.set(null);
    this.error.set(null);
    this.state.set('loading');
    this.timer = setTimeout(() => this.fetch(null), GM_DEBOUNCE_MS);
  }

  protected retry(): void {
    this.schedule(this.query);
  }

  private fetch(cursor: string | null, streak = 0): void {
    const filters = { ...this.request() };
    delete filters.gmPublicIds;
    delete filters.excludeGmPublicIds;
    this.listSub = this.api
      .searchGms({ filters, q: this.query || undefined, cursor: cursor ?? undefined })
      .subscribe({
        next: (page) => {
          const before = cursor ? this.found() : [];
          const known = new Set(before.map((g) => g.publicId));
          const fresh = page.items.filter((g) => !known.has(g.publicId));
          this.found.set([...before, ...fresh]);
          this.nextCursor.set(page.nextCursor);
          // Порожня сторінка з курсором — «перегляд обмежено», а не кінець списку.
          if (!fresh.length && page.nextCursor && streak < MAX_AUTO_CONTINUE) {
            this.fetch(page.nextCursor, streak + 1);
            return;
          }
          const appended = this.state() === 'loadingMore';
          this.state.set('ready');
          if (appended) this.reopen(fresh[0]?.publicId);
        },
        error: (err: unknown) => {
          this.error.set(errorKey(err));
          this.state.set('ready');
        },
      });
  }

  protected onSelected(event: MatAutocompleteSelectedEvent): void {
    const publicId = event.option.value as string;
    const field = this.field()?.nativeElement;
    if (publicId === MORE) {
      // Вибір варіанта стирає поле — повертаємо введене.
      if (field) field.value = this.query;
      const cursor = this.nextCursor();
      if (!cursor) return;
      this.cancelList();
      this.state.set('loadingMore');
      this.fetch(cursor);
      return;
    }
    if (field) field.value = '';
    const gm = this.found().find((g) => g.publicId === publicId);
    if (gm) this.remember([gm]);
    this.query = '';
    if (this.full()) return;
    this.pickedLast = this.selected().length === SEARCH_GMS_MAX - 1;
    this.changed.emit([...this.selected(), publicId]);
    this.resetList();
  }

  /** «Лише» ↔ «крім» (без місця в іншому списку — нічого). */
  protected toggle(publicId: string): void {
    if (this.excluded().includes(publicId)) {
      if (this.full()) return;
      this.excludedChanged.emit(this.excluded().filter((id) => id !== publicId));
      this.changed.emit([...this.selected(), publicId]);
    } else {
      if (this.excluded().length >= SEARCH_GMS_MAX) return;
      this.hints.used('exclude');
      this.changed.emit(this.selected().filter((id) => id !== publicId));
      this.excludedChanged.emit([...this.excluded(), publicId]);
    }
  }

  protected remove(publicId: string): void {
    const index = this.chips().findIndex((c) => c.publicId === publicId);
    if (this.excluded().includes(publicId)) {
      this.excludedChanged.emit(this.excluded().filter((id) => id !== publicId));
    } else {
      this.changed.emit(this.selected().filter((id) => id !== publicId));
    }
    // Фокус — на сусідній вибраний, а без них — у поле.
    afterNextRender(
      () => {
        const buttons = this.host.nativeElement.querySelectorAll<HTMLElement>('.chip-remove');
        const next = buttons[Math.min(index, buttons.length - 1)];
        (next ?? this.field()?.nativeElement)?.focus();
      },
      { injector: this.injector },
    );
  }

  protected onAvatarError(url: string): void {
    this.brokenAvatars.update((set) => new Set(set).add(url));
  }

  /** Варіант не підставляється в поле: вибрані — окремо. */
  protected readonly display = (): string => '';

  /** Після «Показати ще» список знову відкритий, активний — перший з доданих. */
  private reopen(publicId: string | undefined): void {
    afterNextRender(
      () => {
        const trigger = this.trigger();
        if (!trigger) return;
        trigger.openPanel();
        const options = trigger.autocomplete.options.toArray();
        const index = options.findIndex((o) => o.value === publicId);
        if (index >= 0) trigger.autocomplete._keyManager.setActiveItem(index);
      },
      { injector: this.injector },
    );
  }

  private resetList(): void {
    this.cancelList();
    this.found.set([]);
    this.nextCursor.set(null);
    this.error.set(null);
    this.state.set('idle');
  }

  private cancelList(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.listSub?.unsubscribe();
    this.listSub = null;
  }
}
