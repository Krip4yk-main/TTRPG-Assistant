import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  type ElementRef,
  afterNextRender,
  inject,
  Injector,
  signal,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import type { MatOption } from '@angular/material/core';
import { MatIcon } from '@angular/material/icon';
import { MatSelect } from '@angular/material/select';
import { TranslatePipe } from '@ngx-translate/core';
import { textMatcher } from './text-match';

/** Клас прихованого пошуком пункту (styles.less: `display: none`). */
export const FILTERED_OUT = 'nri-filtered-out';

/**
 * Пошук у списку `mat-select`: перший рядок усередині `<mat-select>` — `<nri-select-search />`.
 * Друкуєш на закритому полі — список відкривається з набраним; у відкритому — фільтр на льоту
 * («розумний», `text-match`): за текстом пункту й `data-search` (наприклад, коди й інші назви).
 * Вибір, галочки, ліміти, вигляд — самого `mat-select`: пункти лише ховаються, не зникають,
 * тож вибране поза фільтром лишається вибраним. Стрілки й Enter у полі пошуку ходять видимими.
 */
@Component({
  selector: 'nri-select-search',
  imports: [MatIcon, TranslatePipe],
  templateUrl: './select-search.html',
  styleUrl: './select-search.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SelectSearch {
  private readonly select = inject(MatSelect);
  private readonly injector = inject(Injector);
  private readonly input = viewChild.required<ElementRef<HTMLInputElement>>('input');

  protected readonly query = signal('');
  protected readonly empty = signal(false);

  constructor() {
    const host = this.select._elementRef.nativeElement as HTMLElement;
    // Друк на закритому полі: відкрити список із набраним замість «стрибка» до пункту.
    const onClosedKey = (e: KeyboardEvent) => {
      if (this.select.panelOpen || this.select.disabled) return;
      if (e.key.length !== 1 || e.key === ' ' || e.ctrlKey || e.metaKey || e.altKey) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      this.query.set(e.key);
      this.select.open();
    };
    host.addEventListener('keydown', onClosedKey, true);
    inject(DestroyRef).onDestroy(() => host.removeEventListener('keydown', onClosedKey, true));

    this.select.openedChange.pipe(takeUntilDestroyed()).subscribe((open) => {
      if (open) {
        afterNextRender(
          () => {
            this.apply(false);
            this.input().nativeElement.focus();
          },
          { injector: this.injector },
        );
      } else {
        this.query.set('');
        this.apply(false);
      }
    });
  }

  protected setQuery(text: string): void {
    this.query.set(text);
    this.apply(true);
  }

  private options(): MatOption[] {
    return this.select.options?.toArray() ?? [];
  }

  private visible(o: MatOption): boolean {
    return !o._getHostElement().classList.contains(FILTERED_OUT);
  }

  /** Ховає пункти, що не підходять; `moveActive` — активний пункт на перший видимий. */
  private apply(moveActive: boolean): void {
    const match = textMatcher(this.query());
    let shown = 0;
    for (const o of this.options()) {
      const el = o._getHostElement();
      const ok = match([o.viewValue, el.dataset['search'] ?? '']);
      el.classList.toggle(FILTERED_OUT, !ok);
      if (ok) shown++;
    }
    this.empty.set(shown === 0);
    const km = this.select._keyManager;
    if (!km) return;
    const active = km.activeItem;
    if (moveActive || !active || !this.visible(active)) {
      const first = this.options().find((o) => this.visible(o) && !o.disabled);
      if (first) km.setActiveItem(first);
      else km.updateActiveItem(-1);
    }
  }

  /** Стрілки й Enter — по видимих пунктах; решта клавіш — лише полю пошуку. */
  protected onKeydown(e: KeyboardEvent): void {
    const km = this.select._keyManager;
    if (e.key === 'Escape' || e.key === 'Tab') return; // закриття — самого mat-select
    e.stopPropagation();
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const list = this.options().filter((o) => this.visible(o) && !o.disabled);
      if (!list.length || !km) return;
      const i = km.activeItem ? list.indexOf(km.activeItem) : -1;
      const next =
        e.key === 'ArrowDown'
          ? list[Math.min(list.length - 1, i + 1)]
          : list[Math.max(0, i === -1 ? 0 : i - 1)];
      km.setActiveItem(next!);
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      const active = km?.activeItem;
      if (active && this.visible(active) && !active.disabled) active._selectViaInteraction();
    }
  }
}
