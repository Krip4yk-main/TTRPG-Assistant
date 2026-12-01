import { DOCUMENT } from '@angular/common';
import { Injectable, inject } from '@angular/core';
import { TOUR_MENU_ANCHOR, type TourStepView } from './tour-steps';

/** Скільки чекати елемента кроку (сторінка ще вантажиться) і пунктів відкритого меню. */
const ANCHOR_WAIT_MS = 1500;
/** Є запасний елемент — головного довго не чекаємо: з'явиться згодом, підсвітка перейде на нього. */
const SPARE_WAIT_MS = 400;
const MENU_WAIT_MS = 600;
const POLL_MS = 50;

/** Усе, що навчання питає в сторінки: де елемент, чи відкрите меню, чи зайнята людина. */
@Injectable({ providedIn: 'root' })
export class TourDom {
  private readonly doc = inject(DOCUMENT);
  /** Кнопка меню, яке відкрило навчання. */
  private openedMenu: HTMLElement | null = null;
  /** Вона ж і після закриття: меню повертає їй фокус. */
  private lastMenu: HTMLElement | null = null;

  /** Видимі елементи кроку: першого з `anchors`, що є на екрані; у меню — ще його кнопка. */
  find(step: TourStepView): HTMLElement[] {
    for (const a of step.anchors) {
      const found = this.visible(a.name);
      if (found.length > 0) return a.all ? found : found.slice(0, 1);
    }
    return step.menu ? this.visible(TOUR_MENU_ANCHOR).slice(0, 1) : [];
  }

  /**
   * Чекає, доки з'явиться головний елемент кроку; немає — відкриває меню навігації, якщо елемент
   * може бути там. Повертається завжди: без елемента картка стоїть сама.
   */
  async reveal(step: TourStepView, cancelled: () => boolean): Promise<void> {
    const [main, ...rest] = step.anchors;
    if (!main) return;
    const inMenu = () => !!step.menu && this.menuButton() !== null;
    // Єдиний елемент — пункт згорнутого меню: чекати його на сторінці нема чого.
    if (!inMenu() || rest.length > 0) {
      const ready = () => this.visible(main.name).length > 0;
      const spare = () => rest.some((a) => this.visible(a.name).length > 0);
      await this.until(ready, rest.length > 0 ? SPARE_WAIT_MS : ANCHOR_WAIT_MS, cancelled);
      if (rest.length > 0 && !inMenu()) {
        await this.until(() => ready() || spare(), ANCHOR_WAIT_MS - SPARE_WAIT_MS, cancelled);
      }
    }
    const shown = () => step.anchors.some((a) => this.visible(a.name).length > 0);
    if (cancelled() || shown()) return;
    const button = step.menu ? this.menuButton() : null;
    if (!button) return;
    if (button.getAttribute('aria-expanded') !== 'true') button.click();
    this.openedMenu = this.lastMenu = button;
    await this.until(shown, MENU_WAIT_MS, cancelled);
  }

  /** Меню, яке відкрило навчання, закриває теж воно. */
  closeMenu(): void {
    const button = this.openedMenu;
    this.openedMenu = null;
    // Кнопка могла вже сховатись (екран став широким) — меню однаково закривається нею.
    if (button?.isConnected && button.getAttribute('aria-expanded') === 'true') button.click();
  }

  /** Меню відкрите, а елемент кроку тим часом з'явився на самій сторінці. */
  menuInTheWay(found: readonly HTMLElement[]): boolean {
    const el = found[0];
    return (
      this.openedMenu?.getAttribute('aria-expanded') === 'true' &&
      !!el &&
      el.dataset['tour'] !== TOUR_MENU_ANCHOR &&
      !el.closest('.cdk-overlay-pane')
    );
  }

  /** Перемикач виду показує короткі підписи (вузький екран). */
  shortViewLabels(): boolean {
    const label = this.doc.querySelector('[data-tour="view-switch"] .short');
    return !!label && this.doc.defaultView?.getComputedStyle(label).display !== 'none';
  }

  /** Відкрито діалог, меню чи іншу накладку сайту (підказки не рахуються). */
  overlayOpen(): boolean {
    return this.panes().length > 0;
  }

  /** Те саме, крім меню, яке відкрило навчання. */
  foreignOverlay(): boolean {
    const own = this.menuPane();
    return this.panes().some((p) => p !== own);
  }

  /** Елемент — меню навчання чи його кнопка (фокус там не людина поставила). */
  ownsMenuFocus(el: Element): boolean {
    return el === this.lastMenu || !!this.menuPane()?.contains(el);
  }

  /** Людина в полі введення. */
  typing(): boolean {
    const el = this.doc.activeElement;
    return (
      el instanceof HTMLElement &&
      (el.isContentEditable || el.matches('input, textarea, select, [role="combobox"]'))
    );
  }

  hidden(): boolean {
    return this.doc.visibilityState === 'hidden';
  }

  private panes(): Element[] {
    return Array.from(this.doc.querySelectorAll('.cdk-overlay-pane')).filter(
      (p) => p.childElementCount > 0 && !p.classList.contains('mat-mdc-tooltip-panel'),
    );
  }

  /** Меню, яке відкрило навчання. */
  menuPane(): Element | null {
    const id = this.openedMenu?.getAttribute('aria-controls');
    return (id ? this.doc.getElementById(id)?.closest('.cdk-overlay-pane') : null) ?? null;
  }

  private menuButton(): HTMLElement | null {
    return this.visible(TOUR_MENU_ANCHOR)[0] ?? null;
  }

  private visible(name: string): HTMLElement[] {
    return Array.from(this.doc.querySelectorAll<HTMLElement>(`[data-tour="${name}"]`)).filter(
      (el) => {
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) return false;
        return this.doc.defaultView?.getComputedStyle(el).visibility !== 'hidden';
      },
    );
  }

  private async until(ok: () => boolean, ms: number, cancelled: () => boolean): Promise<void> {
    for (let left = ms; left > 0 && !cancelled() && !ok(); left -= POLL_MS) {
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    }
  }
}
