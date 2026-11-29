import { DOCUMENT } from '@angular/common';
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
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { TranslateService } from '@ngx-translate/core';
import { TOUR_ROLE_CHOICES, TOUR_WELCOME } from '@nri/shared';
import { AuthStore } from '../../../core/auth/auth.store';
import { PublicConfigStore } from '../../../core/config/public-config.store';
import { TourDom } from '../tour-dom';
import { type Box, TOUR_SHEET_QUERY, placeCard, scrollDelta, unionBox } from '../tour-placement';
import { TOUR_STEP_VIEWS } from '../tour-steps';
import { fillText } from '../tour-texts';
import { TourService } from '../tour.service';

/** Відступ рамки від елемента. */
const RING = 6;
const REVEAL_MARGIN = 12;

const sameBox = (a: Box | null, b: Box | null) =>
  a === b ||
  (!!a &&
    !!b &&
    a.left === b.left &&
    a.top === b.top &&
    a.width === b.width &&
    a.height === b.height);

/**
 * Картка кроку й підсвітка елемента. Немодальна: сторінкою можна користуватись, підсвічений
 * елемент — натискати. Стежить за елементом (прокрутка, розмір, перемальована сторінка чи
 * оболонка); на вузькому екрані стоїть знизу, а елемент прокручується над нею. Esc — «Перенести».
 * Слухачі живуть, лише доки картка відкрита. Матеріал дизайну — токени `--nri-tour-*` і класи
 * `.nri-tour-*` (див. `tour-card.less`).
 */
@Component({
  selector: 'nri-tour-card',
  imports: [MatButtonModule],
  templateUrl: './tour-card.html',
  styleUrl: './tour-card.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[style.height.px]': 'spacer()' },
})
export class TourCard {
  protected readonly tour = inject(TourService);
  private readonly dom = inject(TourDom);
  private readonly auth = inject(AuthStore);
  private readonly config = inject(PublicConfigStore);
  private readonly translate = inject(TranslateService);
  private readonly injector = inject(Injector);
  private readonly doc = inject(DOCUMENT);
  private readonly win = this.doc.defaultView!;

  private readonly layer = viewChild.required<ElementRef<HTMLElement>>('layer');
  private readonly cardEl = viewChild<ElementRef<HTMLElement>>('card');
  private readonly heading = viewChild<ElementRef<HTMLElement>>('heading');

  protected readonly hole = signal<Box | null>(null, { equal: sameBox });
  protected readonly spot = signal(
    { left: 0, top: 0 },
    { equal: (a, b) => a.left === b.left && a.top === b.top },
  );
  protected readonly sheet = signal(false);
  /** Місце під карткою-смугою в кінці сторінки: до низу можна догортати. */
  protected readonly spacer = signal(0);

  protected readonly view = computed(() => {
    const card = this.tour.card();
    const texts = this.tour.texts();
    if (!card || !texts) return null;
    const { ui } = texts;
    const { key, position } = card;
    const params = {
      nickname: this.auth.me()?.nickname ?? '',
      postpone: ui.postpone,
      decline: ui.decline,
      ...Object.fromEntries(
        Object.entries(TOUR_STEP_VIEWS[key].names ?? {}).map(([name, id]) => [
          name,
          this.translate.instant(id) as string,
        ]),
      ),
    };
    const fill = (text: string | undefined) => (text ? fillText(text, params) : '');
    const own: { title: string; lead: string; text: string; note?: string; channel?: string } =
      key === TOUR_WELCOME ? texts.welcome : texts.steps[key];
    const title = fill(own.title);
    const welcome = key === TOUR_WELCOME;
    const paragraphs = card.resume
      ? [fillText(texts.resume.text, { step: title })]
      : [
          fill(own.text),
          welcome ? '' : fill(own.note),
          // Канал — лише коли його налаштовано.
          this.config.gamesChannelEnabled() ? fill(own.channel) : '',
        ].filter((p) => p !== '');
    return {
      key,
      ui,
      guide: texts.guide,
      title: card.resume ? texts.resume.title : title,
      lead: card.resume ? texts.resume.lead : fill(own.lead),
      paragraphs,
      progress: position ? fillText(ui.stepOf, { n: position.n, total: position.total }) : null,
      roles:
        welcome && !card.resume
          ? TOUR_ROLE_CHOICES.map((id) => ({ id, label: texts.welcome.roles[id] }))
          : null,
      welcomeNote: welcome ? fill(own.note) : '',
      back: !card.first && !card.resume,
      nextLabel: card.resume ? ui.resume : welcome ? null : card.last ? ui.finish : ui.next,
    };
  });

  private returnFocus: HTMLElement | null = null;
  private frame: number | null = null;
  private anchors: HTMLElement[] = [];
  private needReveal = true;
  private readonly resizes: ResizeObserver | null;
  private readonly media: MediaQueryList | null;

  constructor() {
    const active = this.doc.activeElement;
    this.returnFocus = active instanceof HTMLElement && active !== this.doc.body ? active : null;
    this.media = this.win.matchMedia?.(TOUR_SHEET_QUERY) ?? null;
    const schedule = this.schedule;
    this.resizes = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule);
    const mutations = new MutationObserver((list) => {
      // Власні зміни картки сторінки не зсувають.
      if (list.some((m) => !this.layer().nativeElement.contains(m.target))) schedule();
    });
    const doc = this.doc;
    doc.addEventListener('scroll', schedule, { capture: true, passive: true });
    doc.addEventListener('transitionend', schedule, { capture: true, passive: true });
    doc.addEventListener('keydown', this.onKeydown);
    this.win.addEventListener('resize', this.onResize);
    inject(DestroyRef).onDestroy(() => {
      doc.removeEventListener('scroll', schedule, { capture: true });
      doc.removeEventListener('transitionend', schedule, { capture: true });
      doc.removeEventListener('keydown', this.onKeydown);
      this.win.removeEventListener('resize', this.onResize);
      mutations.disconnect();
      this.resizes?.disconnect();
      if (this.frame !== null) this.win.cancelAnimationFrame(this.frame);
      this.giveFocusBack();
    });
    afterNextRender(() => mutations.observe(doc.body, { childList: true, subtree: true }));

    // Новий крок — фокус на заголовок, шар над усім, що тим часом відкрилось.
    let shown: string | null = null;
    effect(() => {
      const card = this.tour.card();
      const id = card && `${card.key}:${card.resume}`;
      if (!this.view() || id === shown) return;
      shown = id;
      untracked(() => this.onStep());
    });
    // Голос дизайну змінився — текст інший, розмір і місце теж; сторінка могла перемалюватись.
    let texts = this.tour.texts();
    effect(() => {
      const now = this.tour.texts();
      if (now === texts) return;
      texts = now;
      this.needReveal = true;
      schedule();
    });
  }

  private onStep(): void {
    this.needReveal = true;
    afterNextRender(
      () => {
        this.raise();
        this.focusHeading();
        this.update();
        // Меню, яке відкрив чи закрив крок, забирає фокус собі трохи згодом.
        setTimeout(() => {
          if (!this.cardHasFocus()) this.focusHeading();
          this.schedule();
        }, 150);
      },
      { injector: this.injector },
    );
  }

  /** Верхній шар браузера; без Popover API — звичайний `z-index`. */
  private raise(): void {
    const el = this.layer().nativeElement;
    if (typeof el.showPopover !== 'function') return;
    try {
      if (el.matches(':popover-open')) el.hidePopover();
      el.showPopover();
    } catch {
      // Елемент уже не в документі.
    }
  }

  private focusHeading(): void {
    this.heading()?.nativeElement.focus({ preventScroll: true });
  }

  private cardHasFocus(): boolean {
    return !!this.cardEl()?.nativeElement.contains(this.doc.activeElement);
  }

  /** Фокус — туди, де був до навчання; того вже немає — на вміст сторінки. */
  private giveFocusBack(): void {
    const active = this.doc.activeElement;
    if (active && active !== this.doc.body && !this.cardHasFocus()) return;
    const target = this.returnFocus?.isConnected
      ? this.returnFocus
      : this.doc.getElementById('main-content');
    // Після знищення картки: інакше браузер скине фокус разом із нею.
    setTimeout(() => {
      const now = this.doc.activeElement;
      if (!now || now === this.doc.body) target?.focus({ preventScroll: true });
    });
  }

  private readonly schedule = () => {
    this.frame ??= this.win.requestAnimationFrame(() => {
      this.frame = null;
      this.update();
    });
  };

  private readonly onResize = () => {
    this.needReveal = true; // поворот екрана
    this.schedule();
  };

  private readonly onKeydown = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return;
    // Esc у діалозі, меню чи полі — їхній; у картці — «Перенести» завжди.
    if (!this.cardHasFocus() && (this.dom.overlayOpen() || this.dom.typing())) return;
    e.preventDefault();
    this.tour.postpone();
  };

  private update(): void {
    const card = this.tour.card();
    const el = this.cardEl()?.nativeElement;
    if (!card || !el) return;
    const sheet = !!this.media?.matches;
    this.sheet.set(sheet);
    const size = { width: el.offsetWidth, height: el.offsetHeight };
    const screen = { width: this.doc.documentElement.clientWidth, height: this.win.innerHeight };
    this.spacer.set(sheet ? size.height : 0);
    const anchors = card.resume ? [] : this.dom.find(TOUR_STEP_VIEWS[card.key]);
    this.observe(anchors, el);
    if (this.needReveal && anchors.length > 0) {
      this.needReveal = false;
      this.reveal(anchors[0]!, screen.height - (sheet ? size.height : 0));
    }
    const box = unionBox(
      anchors.map((a) => {
        const r = a.getBoundingClientRect();
        return {
          left: r.left - RING,
          top: r.top - RING,
          right: r.right + RING,
          bottom: r.bottom + RING,
        };
      }),
      // Смугою знизу картка накриває низ вікна: рамка — лише над нею.
      sheet ? { ...screen, height: screen.height - size.height } : screen,
    );
    this.hole.set(box);
    if (!sheet) this.spot.set(placeCard(box, size, screen));
  }

  private observe(anchors: HTMLElement[], card: HTMLElement): void {
    const same =
      anchors.length === this.anchors.length && anchors.every((a, i) => a === this.anchors[i]);
    if (same && this.anchors.length > 0) return;
    this.anchors = anchors;
    this.resizes?.disconnect();
    for (const el of [...anchors, card, this.doc.body]) this.resizes?.observe(el);
  }

  /** Елемент — у вільну смугу під шапкою й над карткою. У шапці чи меню — не чіпаємо. */
  private reveal(el: HTMLElement, to: number): void {
    const header = this.doc.querySelector('header');
    if (header?.contains(el) || el.closest('.cdk-overlay-pane')) return;
    const sticky = header && this.win.getComputedStyle(header).position === 'sticky';
    const from = (sticky ? header.getBoundingClientRect().bottom : 0) + REVEAL_MARGIN;
    const top = scrollDelta(el.getBoundingClientRect(), from, to - REVEAL_MARGIN);
    if (top === 0) return;
    const calm = this.win.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    this.win.scrollBy({ top, behavior: calm ? 'auto' : 'smooth' });
  }
}
