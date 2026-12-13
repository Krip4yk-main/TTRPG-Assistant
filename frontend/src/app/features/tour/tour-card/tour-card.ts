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
import { MatTooltipModule } from '@angular/material/tooltip';
import { TranslateService } from '@ngx-translate/core';
import { TOUR_ROLE_CHOICES, TOUR_WELCOME, type TourStepKey } from '@nri/shared';
import { AuthStore } from '../../../core/auth/auth.store';
import { PublicConfigStore } from '../../../core/config/public-config.store';
import { ViewModeStore } from '../../../core/view-mode/view-mode.store';
import { TourDom } from '../tour-dom';
import { type Box, TOUR_SHEET_QUERY, placeCard, scrollDelta, unionBox } from '../tour-placement';
import { TOUR_STEP_VIEWS } from '../tour-steps';
import { type TourTexts, fillText } from '../tour-texts';
import { TourService } from '../tour.service';

/** Відступ рамки від елемента. */
/** Скільки тримати затемнення, доки елемент нового кроку з'явиться. */
const DIM_WAIT_MS = 4000;
const RING = 6;
/** Що лишається доступним поза карткою. */
const UNBLOCKED =
  'script, style, link, .cdk-overlay-container, .cdk-live-announcer-element, .cdk-describedby-message-container';
const REVEAL_MARGIN = 12;

const sameBox = (a: Box | null, b: Box | null) =>
  a === b ||
  (!!a &&
    !!b &&
    a.left === b.left &&
    a.top === b.top &&
    a.width === b.width &&
    a.height === b.height);

/** Тексти кроку (частини, яких у кроку немає, — порожні). */
function textsOf(
  texts: TourTexts,
  key: TourStepKey,
): {
  title: string;
  lead: string;
  text: string;
  note?: string;
  channel?: string;
  telegram?: string;
} {
  return key === TOUR_WELCOME ? texts.welcome : texts.steps[key];
}

/**
 * Картка кроку й підсвітка елемента. Модальна: доки вона відкрита, сторінка не натискається
 * (`.shield`) і недоступна з клавіатури (`inert`), зокрема підсвічений елемент. Стежить за елементом (прокрутка, розмір, перемальована сторінка чи
 * оболонка); на вузькому екрані стоїть знизу, а елемент прокручується над нею. Esc — «Перенести».
 * Слухачі живуть, лише доки картка відкрита. Матеріал дизайну — токени `--nri-tour-*` і класи
 * `.nri-tour-*` (див. `tour-card.less`).
 */
@Component({
  selector: 'nri-tour-card',
  imports: [MatButtonModule, MatTooltipModule],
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
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;

  private readonly layer = viewChild.required<ElementRef<HTMLElement>>('layer');
  private readonly cardEl = viewChild<ElementRef<HTMLElement>>('card');
  private readonly body = viewChild<ElementRef<HTMLElement>>('body');
  private readonly heading = viewChild<ElementRef<HTMLElement>>('heading');

  protected readonly hole = signal<Box | null>(null, { equal: sameBox });
  /** Елемента ще немає (сторінка вантажиться): затемнення лишається, щоб екран не блимав. */
  protected readonly waiting = signal(false);
  /** Затемнення з вирізом під елемент; `null` — без затемнення. */
  protected readonly dim = computed(() => {
    const h = this.hole();
    if (!h) return this.waiting() ? 'none' : null;
    const r = h.left + h.width;
    const b = h.top + h.height;
    return (
      'polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 0, ' +
      `${h.left}px ${h.top}px, ${h.left}px ${b}px, ${r}px ${b}px, ${r}px ${h.top}px, ${h.left}px ${h.top}px)`
    );
  });
  protected readonly spot = signal(
    { left: 0, top: 0 },
    { equal: (a, b) => a.left === b.left && a.top === b.top },
  );
  protected readonly sheet = signal(false);
  /** Місце під карткою-смугою в кінці сторінки: до низу можна догортати. */
  protected readonly spacer = signal(0);

  /** Текст не вміщується: унизу є ще. */
  protected readonly more = signal(false);
  private readonly shortLabels = signal(false);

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
        Object.entries({
          ...TOUR_STEP_VIEWS[key].names,
          ...(this.shortLabels() ? TOUR_STEP_VIEWS[key].shortNames : null),
        }).map(([name, id]) => [name, this.translate.instant(id) as string]),
      ),
    };
    const fill = (text: string | undefined) => (text ? fillText(text, params) : '');
    const own = textsOf(texts, key);
    const title = fill(own.title);
    const welcome = key === TOUR_WELCOME;
    const ask = card.leaveTo ? texts.leave : card.resume ? texts.resume : null;
    const target = card.leaveTo ? textsOf(texts, card.leaveTo).title : title;
    const paragraphs = ask
      ? [fillText(ask.text, { step: fill(target) })]
      : [
          fill(own.text),
          welcome || (key === 'viewSwitch' && this.mode() === 'gm') ? '' : fill(own.note),
          // Канал — лише коли його налаштовано.
          this.config.gamesChannelEnabled() ? fill(own.channel) : '',
          this.canLinkTelegram() ? fill(own.telegram) : '',
        ].filter((p) => p !== '');
    return {
      key,
      ui,
      guide: texts.guide,
      title: ask?.title ?? title,
      lead: ask?.lead ?? fill(own.lead),
      paragraphs,
      progress: position ? fillText(ui.stepOf, { n: position.n, total: position.total }) : null,
      roles:
        welcome && !ask
          ? TOUR_ROLE_CHOICES.map((id) => ({ id, label: texts.welcome.roles[id] }))
          : null,
      welcomeNote: welcome && !ask ? fill(own.note) : '',
      // «Новачку» (План 73): у вітанні й на останньому кроці — у новій вкладці, навчання не переривається.
      newcomers: !ask && (welcome || card.last),
      leaving: card.leaveTo !== null,
      back: !card.first && !ask,
      nextLabel: card.leaveTo
        ? ui.leave
        : card.resume
          ? ui.resume
          : welcome
            ? null
            : card.last
              ? ui.finish
              : ui.next,
    };
  });

  protected readonly mode = inject(ViewModeStore).mode;
  /** Telegram можна прив'язати й ще не прив'язано. */
  private readonly canLinkTelegram = computed(
    () =>
      this.config.telegramLogin() &&
      !this.auth.me()?.identities.some((i) => i.provider === 'telegram'),
  );

  private returnFocus: HTMLElement | null = null;
  private frame: number | null = null;
  private anchors: HTMLElement[] = [];
  private needReveal = true;
  private waitTimer: ReturnType<typeof setTimeout> | null = null;
  /** Сторінка, на якій востаннє показували елемент: нова — без плавної прокрутки. */
  private revealedAt = '';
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
      this.destroyed = true;
      this.unblock();
      if (this.waitTimer !== null) clearTimeout(this.waitTimer);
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
      const id = card && `${card.key}:${card.resume}:${card.leaveTo}`;
      if (!this.view() || id === shown) return;
      shown = id;
      untracked(() => this.onStep(!!card?.quiet));
    });
    // Перехід до кроку — затемнення тримається, навіть коли стару сторінку вже прибрано.
    effect(() => {
      if (this.tour.busy()) untracked(() => this.wait());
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

  /** Усе поза карткою, що навчання зробило недоступним. */
  private readonly blocked = new Set<Element>();

  /**
   * Сторінка — поза досяжністю клавіатури й читачів екрана: сусіди на шляху від картки до `body`
   * і меню, яке відкрило навчання. Накладки (підказки, діалоги) й оголошення — ні.
   */
  private block(): void {
    const targets: (Element | null)[] = [this.dom.menuPane()];
    for (let el: Element = this.host; el !== this.doc.body && el.parentElement;) {
      const self = el;
      el = el.parentElement;
      targets.push(...Array.from(el.children).filter((c) => c !== self));
    }
    for (const el of targets) {
      if (!el || el.matches(UNBLOCKED) || el.hasAttribute('inert')) continue;
      el.setAttribute('inert', '');
      this.blocked.add(el);
    }
  }

  private unblock(): void {
    for (const el of this.blocked) el.removeAttribute('inert');
    this.blocked.clear();
  }

  private onStep(quiet: boolean): void {
    this.needReveal = true;
    this.wait();
    // Картка змінилась сама (незбережене збережено), а людина — на сторінці: не перебиваємо.
    if (quiet && !this.cardHasFocus()) {
      this.schedule();
      return;
    }
    afterNextRender(
      () => {
        this.raise();
        this.focusHeading();
        this.update();
        this.keepFocus(this.heading()?.nativeElement ?? null);
      },
      { injector: this.injector },
    );
  }

  private wait(): void {
    if (this.waitTimer !== null) clearTimeout(this.waitTimer);
    const card = this.tour.card();
    const spot = !!card && !card.resume && !card.leaveTo;
    this.waiting.set(spot && TOUR_STEP_VIEWS[card.key].anchors.length > 0);
    this.waitTimer = setTimeout(() => this.waiting.set(false), DIM_WAIT_MS);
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

  /**
   * Меню, яке навчання відкрило чи закрило, забирає фокус собі трохи згодом: повертаємо його
   * туди, де був. Куди людина перейшла сама — не чіпаємо.
   */
  private keepFocus(prev: HTMLElement | null): void {
    setTimeout(() => {
      if (this.destroyed) return;
      this.restoreFocus(prev);
      this.schedule();
    }, 150);
  }

  private restoreFocus(prev: HTMLElement | null): void {
    const active = this.doc.activeElement;
    const lost = !active || active === this.doc.body;
    if (!lost && !this.dom.ownsMenuFocus(active)) return;
    if (prev?.isConnected) prev.focus({ preventScroll: true });
    else if (prev) this.focusHeading();
    else if (!lost) (active as HTMLElement).blur();
  }

  /** Елемент із фокусом; ніде — `null`. */
  private focused(): HTMLElement | null {
    const el = this.doc.activeElement;
    return el instanceof HTMLElement && el !== this.doc.body ? el : null;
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

  private width = this.win.innerWidth;
  private destroyed = false;

  private readonly onResize = () => {
    this.needReveal = true; // поворот екрана
    this.schedule();
    const { innerWidth } = this.win;
    const card = this.tour.card();
    if (innerWidth === this.width || !card || this.tour.busy()) return;
    // Пише чи працює в діалозі: меню не чіпаємо, до наступної зміни ширини.
    if (this.dom.typing() || this.dom.foreignOverlay()) return;
    this.width = innerWidth;
    // Навігація перейшла з рядка в меню чи навпаки: відкрите меню закриваємо, потрібне — відкриваємо.
    const prev = this.focused();
    const stale = () => this.destroyed || this.tour.card() !== card;
    this.dom.closeMenu();
    if (card.resume || card.leaveTo) return;
    void this.dom.reveal(TOUR_STEP_VIEWS[card.key], stale).then(() => {
      if (stale()) return;
      this.raise();
      this.restoreFocus(prev);
      this.schedule();
      this.keepFocus(prev);
    });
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
    this.block();
    const sheet = !!this.media?.matches;
    this.sheet.set(sheet);
    const size = { width: el.offsetWidth, height: el.offsetHeight };
    const screen = { width: this.doc.documentElement.clientWidth, height: this.win.innerHeight };
    this.spacer.set(sheet ? size.height : 0);
    const anchors = card.resume || card.leaveTo ? [] : this.dom.find(TOUR_STEP_VIEWS[card.key]);
    // Під час переходу меню відкриває вже наступний крок.
    if (!this.tour.busy() && this.dom.menuInTheWay(anchors)) {
      const prev = this.focused();
      this.dom.closeMenu();
      this.keepFocus(prev);
    }
    this.shortLabels.set(this.dom.shortViewLabels());
    const body = this.body()?.nativeElement;
    this.more.set(!!body && body.scrollHeight - body.scrollTop - body.clientHeight > 8);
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
    // Під шапкою може лишатися ще й липка плашка про умови.
    const root = this.win.getComputedStyle(this.doc.documentElement);
    const notice = parseFloat(root.getPropertyValue('--nri-notice-height')) || 0;
    const from = (sticky ? header.getBoundingClientRect().bottom + notice : 0) + REVEAL_MARGIN;
    const top = scrollDelta(el.getBoundingClientRect(), from, to - REVEAL_MARGIN);
    if (top === 0) return;
    const calm = this.win.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    // Далекий елемент — одразу: плавна прокрутка довгої сторінки триває понад секунду.
    const far = Math.abs(top) > this.win.innerHeight;
    // Нова сторінка — теж одразу: вона ще домальовується, рух поверх цього блимає.
    const here = this.win.location.pathname;
    const fresh = here !== this.revealedAt;
    this.revealedAt = here;
    this.win.scrollBy({ top, behavior: calm || far || fresh ? 'instant' : 'smooth' });
  }
}
