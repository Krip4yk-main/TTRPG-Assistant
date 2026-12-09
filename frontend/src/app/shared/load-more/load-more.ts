import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  effect,
  inject,
  input,
  output,
  untracked,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { TranslatePipe } from '@ngx-translate/core';

export type LoadMoreState = 'idle' | 'loading' | 'error';

/**
 * Кінець списку, що довантажується (План 77): коли цей блок видно (або майже видно) у прокрутці —
 * просить наступну порцію (`more`). Кнопка «Показати ще» — запасний шлях (клавіатура, старі
 * браузери), під час завантаження — статус, після помилки — повтор. Сторінками з сервера чи
 * частинами вже завантаженого списку (`Chunked`) — однаково.
 *
 * Показуйте його лише тоді, коли далі ще щось є; у списку `<ol>`/`<ul>` — як `<li nri-load-more>`.
 */
@Component({
  selector: 'nri-load-more, li[nri-load-more]',
  imports: [MatButtonModule, TranslatePipe],
  templateUrl: './load-more.html',
  styleUrl: './load-more.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LoadMore {
  readonly state = input<LoadMoreState>('idle');
  /**
   * Прокрутка, у якій живе список (стрічка з `overflow: auto`); не задано — вікно.
   * `null` — ще невідомо (елемент з'явиться пізніше): автоматичне довантаження чекає.
   */
  readonly root = input<HTMLElement | null | undefined>(undefined);
  readonly labelKey = input('common.showMore');
  readonly loadingKey = input('common.loading');
  readonly errorKey = input('common.loadMoreFailed');
  /** Наступна порція: блок видно в прокрутці або натиснуто кнопку. */
  readonly more = output<void>();

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private observer: IntersectionObserver | null = null;

  constructor() {
    // Корінь прокрутки може з'явитися пізніше — спостерігача перебудовуємо разом із ним.
    effect((onCleanup) => {
      const root = this.root();
      if (root === null || typeof IntersectionObserver === 'undefined') return;
      const observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((e) => e.isIntersecting) && untracked(this.state) === 'idle')
            this.more.emit();
        },
        { root: root ?? null, rootMargin: '0px 0px 240px 0px' },
      );
      observer.observe(this.host);
      this.observer = observer;
      onCleanup(() => {
        observer.disconnect();
        if (this.observer === observer) this.observer = null;
      });
    });
    // Порція прийшла, а блок досі видно (список не заповнив прокрутку) — спостерігач скаже ще раз.
    effect(() => {
      if (this.state() !== 'idle' || !this.observer) return;
      this.observer.unobserve(this.host);
      this.observer.observe(this.host);
    });
  }
}
