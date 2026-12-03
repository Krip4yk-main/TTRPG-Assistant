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
import type { Subscription } from 'rxjs';
import { textScorer } from './text-match';

/** Клас прихованого пошуком пункту (styles.less: `display: none`). */
export const FILTERED_OUT = 'nri-filtered-out';

/** Скільки видимих пунктів пропускають PageUp / PageDown. */
const PAGE = 10;

/** Телефон чи планшет: там фокус у полі пошуку відкриває екранну клавіатуру. */
const coarsePointer = (): boolean =>
  typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;

/** Друкований символ (зокрема з AltGr — «ґ» на розширеній українській розкладці). */
function printable(e: KeyboardEvent): boolean {
  if (e.key.length !== 1 || e.metaKey) return false;
  const altGr = e.getModifierState?.('AltGraph') ?? false;
  return altGr || (!e.ctrlKey && !e.altKey);
}

/**
 * Пошук у списку `mat-select`: перший рядок усередині `<mat-select>` — `<nri-select-search />`.
 * Друкуєш на закритому полі — список відкривається з набраним; у відкритому — фільтр на льоту
 * («розумний», `text-match`): за текстом пункту й `data-search` (наприклад, коди й інші назви).
 * Вибір, галочки, ліміти, вигляд — самого `mat-select`: пункти лише ховаються, не зникають,
 * тож вибране поза фільтром лишається вибраним. Стрілки, PageUp/PageDown і Enter у полі пошуку
 * ходять лише видимими; активним стає найкращий збіг. На сенсорних екранах поле не забирає фокус
 * саме (щоб не вискакувала клавіатура), доки людина не торкнеться його.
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
  /** Скільки пунктів видно (для зчитувачів екрана); `null` — без пошуку. */
  protected readonly found = signal<number | null>(null);
  protected readonly empty = signal(false);
  protected readonly activeId = signal<string | null>(null);
  protected readonly panelId = signal('');

  private watching: Subscription | null = null;

  constructor() {
    const host = this.select._elementRef.nativeElement as HTMLElement;
    const onHostKey = (e: KeyboardEvent) => {
      if (this.select.disabled || e.isComposing) return;
      if (!this.select.panelOpen) {
        // Друк на закритому полі: відкрити список із набраним замість «стрибка» до пункту.
        if (!printable(e) || e.key === ' ') return;
        e.preventDefault();
        e.stopImmediatePropagation();
        this.query.set(e.key);
        this.select.open();
        return;
      }
      // Відкритий список, а фокус на самому полі (після кліку по пункту): клавіші — пошуку,
      // інакше стрілки й Enter Material ходили б і прихованими пунктами.
      if (e.target !== host || e.key === 'Escape' || e.key === 'Tab') return;
      const nav = ['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', 'Enter'].includes(e.key);
      if (!nav && !(printable(e) && e.key !== ' ')) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      this.focusInput();
      if (nav) this.onKeydown(e);
      else this.setQuery(this.query() + e.key);
    };
    host.addEventListener('keydown', onHostKey, true);
    inject(DestroyRef).onDestroy(() => {
      host.removeEventListener('keydown', onHostKey, true);
      this.watching?.unsubscribe();
    });

    this.select.openedChange.pipe(takeUntilDestroyed()).subscribe((open) => {
      if (open) {
        this.panelId.set(`${this.select.id}-panel`);
        afterNextRender(
          () => {
            this.watch();
            this.apply(Boolean(this.query()));
            // Відкрили набором — фокус у пошук; дотиком на телефоні — ні (без клавіатури).
            if (this.query() || !coarsePointer()) this.focusInput();
          },
          { injector: this.injector },
        );
      } else {
        this.query.set('');
        this.apply(false);
        this.found.set(null);
      }
    });

    // Кілька: після вибору Material переводить фокус на поле — повертаємо в пошук.
    this.select.optionSelectionChanges.pipe(takeUntilDestroyed()).subscribe((e) => {
      if (!e.isUserInput || !this.select.multiple || !this.select.panelOpen) return;
      if (this.query() || !coarsePointer()) queueMicrotask(() => this.focusInput());
    });
  }

  /** Активний пункт (для aria-activedescendant) і зміни пунктів, поки список відкритий. */
  private watch(): void {
    if (this.watching) return;
    const km = this.select._keyManager;
    this.watching = km.change.subscribe(() => this.activeId.set(km.activeItem?.id ?? null));
    this.watching.add(
      this.select.options.changes.subscribe(() => {
        if (this.select.panelOpen) this.apply(false);
      }),
    );
  }

  private focusInput(): void {
    this.input().nativeElement.focus({ preventScroll: true });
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

  /** Активний пункт + прокрутка до нього з урахуванням рядка пошуку (scroll-margin). */
  private activate(o: MatOption): void {
    this.select._keyManager.setActiveItem(o);
    o._getHostElement().scrollIntoView?.({ block: 'nearest' });
    this.activeId.set(o.id);
  }

  /**
   * Ховає пункти, що не підходять. `moveActive` — активним стає найкращий збіг (точна назва,
   * початок назви, початок слова…), а не просто перший у списку.
   */
  private apply(moveActive: boolean): void {
    const scorer = textScorer(this.query());
    let shown = 0;
    let best: MatOption | null = null;
    let bestScore = 0;
    for (const o of this.options()) {
      const el = o._getHostElement();
      const score = scorer([o.viewValue, ...(el.dataset['search'] ?? '').split(' | ')]);
      el.classList.toggle(FILTERED_OUT, score === 0);
      if (score === 0) continue;
      shown++;
      if (!o.disabled && score > bestScore) {
        best = o;
        bestScore = score;
      }
    }
    this.empty.set(shown === 0);
    this.found.set(this.query().trim() ? shown : null);
    const km = this.select._keyManager;
    if (!km) return;
    const active = km.activeItem;
    if (moveActive || !active || !this.visible(active)) {
      if (best) this.activate(best);
      else {
        km.updateActiveItem(-1);
        this.activeId.set(null);
      }
    }
  }

  /** Стрілки, PageUp/PageDown і Enter — по видимих пунктах; решта клавіш — лише полю пошуку. */
  protected onKeydown(e: KeyboardEvent): void {
    if (e.isComposing) return; // набір через IME ще не завершено
    const km = this.select._keyManager;
    const arrow = e.key === 'ArrowDown' || e.key === 'ArrowUp';
    if (e.key === 'Escape') {
      // Закриває сам mat-select; фокус — назад на поле (не в нікуди).
      setTimeout(() => this.select.focus());
      return;
    }
    if (e.key === 'Tab') return;
    e.stopPropagation();
    if (arrow && e.altKey) {
      e.preventDefault();
      this.select.close();
      this.select.focus();
      return;
    }
    if (arrow || e.key === 'PageDown' || e.key === 'PageUp') {
      e.preventDefault();
      const list = this.options().filter((o) => this.visible(o) && !o.disabled);
      if (!list.length || !km) return;
      const i = km.activeItem ? list.indexOf(km.activeItem) : -1;
      const step =
        e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : e.key === 'PageDown' ? PAGE : -PAGE;
      const from = i === -1 ? (step > 0 ? -1 : 0) : i;
      this.activate(list[Math.max(0, Math.min(list.length - 1, from + step))]!);
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      const active = km?.activeItem;
      if (active && this.visible(active) && !active.disabled) active._selectViaInteraction();
    }
  }
}
