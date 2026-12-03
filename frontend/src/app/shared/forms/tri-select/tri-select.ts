import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  afterNextRender,
  computed,
  inject,
  input,
  output,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import type { MatOptionSelectionChange } from '@angular/material/core';
import { MatFormFieldModule, type SubscriptSizing } from '@angular/material/form-field';
import { MatSelect, MatSelectModule } from '@angular/material/select';
import { TranslatePipe } from '@ngx-translate/core';
import { UsageHints } from '../../../core/tour/usage-hints';
import { FieldClear } from '../field-clear/field-clear';
import { SelectSearch } from '../select-search/select-search';

/** Пункт списку з трьома станами. `search` — додаткові слова пошуку (коди, інші назви). */
export interface TriSelectOption<T extends string | number> {
  value: T;
  label: string;
  search?: string;
  /** Лінія перед пунктом (наприклад, «Інша система» внизу). */
  divider?: boolean;
}

/** Вибране в полі: «лише ці» й «крім цих». */
export interface TriSelectValue<T extends string | number> {
  included: T[];
  excluded: T[];
}

/**
 * Список із трьома станами (План 59, варіант В): клік по пункту — порожньо → ✓ «лише» →
 * ✕ «крім» → порожньо. Усередині — звичайний `mat-select multiple` (вигляд, пошук у списку,
 * дизайни), де вибрані — «лише»; «крім» — невибрані з позначкою ✕ і закресленою назвою. У полі —
 * «лише» через кому й «крім …» кольором застереження; підказка про стани — внизу списку.
 * `max` — скільки можна в кожному зі станів: коли «лише» повний, клік одразу виключає.
 */
@Component({
  selector: 'nri-tri-select',
  imports: [FieldClear, MatFormFieldModule, MatSelectModule, SelectSearch, TranslatePipe],
  templateUrl: './tri-select.html',
  styleUrl: './tri-select.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TriSelect<T extends string | number> {
  /** Уже перекладені тексти. */
  readonly label = input.required<string>();
  readonly options = input.required<readonly TriSelectOption<T>[]>();
  readonly included = input<readonly T[]>([]);
  readonly excluded = input<readonly T[]>([]);
  readonly max = input<number | null>(null);
  readonly name = input('');
  readonly hint = input<string | null>(null);
  readonly subscriptSizing = input<SubscriptSizing>('dynamic');
  /** Хрестик «Очистити» в полі, коли щось вибрано. */
  readonly clearable = input(false);

  readonly changed = output<TriSelectValue<T>>();

  private readonly select = viewChild.required(MatSelect);
  private readonly hints = inject(UsageHints);
  /** Підказка про стани — доки людина вперше щось не виключить (потім ніде; «Скинути навчання» повертає). */
  protected readonly showHint = computed(() => this.hints.shows('exclude'));

  private readonly labels = computed(() => new Map(this.options().map((o) => [o.value, o.label])));

  /** «Лише» — у полі як у звичайного мультиселекта. */
  protected readonly includedText = computed(() =>
    this.included()
      .map((v) => this.labels().get(v))
      .filter(Boolean)
      .join(', '),
  );
  protected readonly excludedText = computed(() =>
    this.excluded()
      .map((v) => this.labels().get(v))
      .filter(Boolean)
      .join(', '),
  );

  protected isExcluded(v: T): boolean {
    return this.excluded().includes(v);
  }

  /** Поза ліміту: обидва стани повні, а пункт ще ні в якому. */
  protected isLocked(v: T): boolean {
    const max = this.max();
    if (max === null || this.included().includes(v) || this.excluded().includes(v)) return false;
    return this.included().length >= max && this.excluded().length >= max;
  }

  constructor() {
    // Клік користувача: mat-select щойно вибрав або зняв пункт — переводимо в наступний стан.
    const destroyRef = inject(DestroyRef);
    afterNextRender(() =>
      this.select()
        .optionSelectionChanges.pipe(takeUntilDestroyed(destroyRef))
        .subscribe((e) => this.cycle(e)),
    );
  }

  private cycle(e: MatOptionSelectionChange<T>): void {
    if (!e.isUserInput) return;
    const v = e.source.value;
    const inc = [...this.included()];
    const exc = [...this.excluded()];
    const max = this.max() ?? Infinity;
    if (e.source.selected) {
      // Порожньо → «лише»; «крім» → порожньо (mat-select його вибрав — знімаємо назад).
      if (exc.includes(v)) {
        e.source.deselect(false);
        this.emit(
          inc,
          exc.filter((x) => x !== v),
        );
      } else if (inc.length >= max) {
        // «Лише» повний — одразу «крім».
        e.source.deselect(false);
        this.emit(inc, [...exc, v]);
      } else {
        this.emit([...inc, v], exc);
      }
    } else {
      // «Лише» → «крім» (або порожньо, якщо «крім» повний).
      this.emit(
        inc.filter((x) => x !== v),
        exc.length >= max ? exc : [...exc, v],
      );
    }
  }

  /** Хрестик у полі: ні «лише», ні «крім». */
  protected clearAll(): void {
    this.emit([], []);
  }

  private emit(included: T[], excluded: T[]): void {
    if (excluded.length > this.excluded().length) this.hints.used('exclude');
    this.changed.emit({ included, excluded });
  }
}
