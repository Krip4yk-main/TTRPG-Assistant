import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  effect,
  inject,
  input,
  signal,
} from '@angular/core';
import { TranslatePipe } from '@ngx-translate/core';

export interface TocItem {
  id: string;
  label: string;
}

/** Розділи сторінки: заголовки `section > h2[id]` у `root` (зокрема з вкладених компонентів). */
export function tocItems(root: ParentNode): TocItem[] {
  return [...root.querySelectorAll<HTMLElement>('section > h2[id]')]
    .map((h) => ({ id: h.id, label: (h.textContent ?? '').trim() }))
    .filter((i) => i.label.length > 0);
}

/** Відступ від верху видимої області для розділу, вищого за екран. */
export const TOC_TOP_GAP = 48;

/**
 * Куди прокрутити сторінку (`scrollY`), щоб розділ було видно: уміщається у видиму область (під
 * шапкою й іншими липкими смугами, `topInset`) — по центру неї; вищий — з відступом `TOC_TOP_GAP`
 * від її верху, а не впритул.
 */
export function tocScrollTarget(
  section: { top: number; height: number },
  scrollY: number,
  viewportHeight: number,
  topInset: number,
): number {
  const visible = viewportHeight - topInset;
  const absTop = section.top + scrollY;
  const y =
    section.height + 2 * TOC_TOP_GAP <= visible
      ? absTop - topInset - (visible - section.height) / 2
      : absTop - topInset - TOC_TOP_GAP;
  return Math.max(0, Math.round(y));
}

/**
 * Зміст довгої сторінки (налаштування акаунта): посилання на її розділи. Пункти збирає сам із
 * заголовків `section > h2[id]` у `root` і оновлює, коли розділи з'являються чи зникають;
 * підсвічує розділ, що зараз на екрані. Натискання — плавна прокрутка й фокус на заголовок.
 * Розкладку (бічна колонка на комп'ютері, стрічка на телефоні) задає сторінка.
 */
@Component({
  selector: 'nri-page-toc',
  imports: [TranslatePipe],
  templateUrl: './page-toc.html',
  styleUrl: './page-toc.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PageToc {
  readonly root = input.required<HTMLElement>();
  /** Ключ перекладу підпису навігації (для читачів екрана). */
  readonly label = input.required<string>();

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  protected readonly items = signal<TocItem[]>([]);
  protected readonly active = signal<string | null>(null);
  /** До цього моменту підсвітку тримає натиснутий пункт (а не прокрутка). */
  private pinnedUntil = 0;

  constructor() {
    const destroy = inject(DestroyRef);
    const host = this.host;
    // Стрічка на телефоні: активний пункт — посередині (гортаємо лише саму стрічку, не сторінку).
    effect(() => {
      const id = this.active();
      const list = host.querySelector<HTMLElement>('ul');
      const link = id ? host.querySelector<HTMLElement>(`a[href="#${CSS.escape(id)}"]`) : null;
      if (!list || !link || list.scrollWidth <= list.clientWidth) return;
      list.scrollTo({ left: link.offsetLeft - (list.clientWidth - link.offsetWidth) / 2 });
    });
    afterNextRender(() => {
      const root = this.root();
      const visible = new Map<string, boolean>();
      const io =
        typeof IntersectionObserver === 'undefined'
          ? null
          : new IntersectionObserver(
              (entries) => {
                for (const e of entries) visible.set(e.target.id, e.isIntersecting);
                const first = this.items().find((i) => visible.get(i.id));
                // Щойно натиснутий пункт не перебиваємо, поки сторінка плавно прокручується.
                if (first && Date.now() > this.pinnedUntil) this.active.set(first.id);
              },
              // Активний — розділ, чий заголовок у смузі біля середини екрана (розділи туди й ставимо).
              { rootMargin: '-30% 0px -45% 0px' },
            );
      const rebuild = () => {
        const next = tocItems(root);
        const prev = this.items();
        if (
          next.length === prev.length &&
          next.every((n, i) => n.id === prev[i]!.id && n.label === prev[i]!.label)
        )
          return;
        this.items.set(next);
        io?.disconnect();
        for (const i of next) {
          const h = root.querySelector<HTMLElement>(`#${CSS.escape(i.id)}`);
          if (h) io?.observe(h);
        }
      };
      rebuild();
      const mo = typeof MutationObserver === 'undefined' ? null : new MutationObserver(rebuild);
      mo?.observe(root, { childList: true, subtree: true, characterData: true });
      destroy.onDestroy(() => {
        mo?.disconnect();
        io?.disconnect();
      });
    });
  }

  protected go(event: Event, id: string): void {
    event.preventDefault();
    const h = this.root().querySelector<HTMLElement>(`#${CSS.escape(id)}`);
    if (!h) return;
    const reduce = matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const section = h.closest('section') ?? h;
    const rect = section.getBoundingClientRect();
    // Зверху — липкі шапка каркаса, плашка про умови й (на телефоні) стрічка самого змісту.
    const rootStyle = getComputedStyle(document.documentElement);
    const px = (name: string) => parseFloat(rootStyle.getPropertyValue(name));
    const header = (px('--nri-header-height') || 64) + (px('--nri-notice-height') || 0);
    const strip = getComputedStyle(this.host).position === 'sticky' && innerWidth < 900;
    const inset = header + (strip ? this.host.offsetHeight : 0);
    scrollTo({
      top: tocScrollTarget({ top: rect.top, height: rect.height }, scrollY, innerHeight, inset),
      behavior: reduce ? 'auto' : 'smooth',
    });
    if (!h.hasAttribute('tabindex')) h.setAttribute('tabindex', '-1');
    h.focus({ preventScroll: true });
    this.active.set(id);
    this.pinnedUntil = Date.now() + 1200;
  }
}
