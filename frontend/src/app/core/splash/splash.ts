import { ApplicationRef, DOCUMENT, Injectable, inject } from '@angular/core';
import { NavigationCancel, NavigationEnd, NavigationError, Router } from '@angular/router';
import { TranslateService } from '@ngx-translate/core';
import { filter, firstValueFrom } from 'rxjs';

/** Елемент екрана завантаження в index.html. */
export const SPLASH_ID = 'nri-splash';
/** Клас <html>, поки екран показано (сайт під ним — `visibility: hidden`). */
export const SPLASH_LOADING_CLASS = 'nri-loading';
/** Клас <html>, поки екран згасає. */
export const SPLASH_FADING_CLASS = 'nri-splash-fading';
/** Найдовше чекати готовності: повільна мережа не тримає людину перед екраном вічно. */
export const SPLASH_MAX_MS = 8000;
/** Тривалість згасання (як transition у index.html). */
export const SPLASH_FADE_MS = 200;
/** Готово швидше за це — без згасання. */
export const SPLASH_QUICK_MS = 150;

/**
 * Екран завантаження (План 61): статичний `#nri-splash` з index.html показано з першого кадру;
 * сайт з'являється, коли завершилась перша навігація, завантажились переклади, застосунок
 * стабільний і шрифти, які вжила перша сторінка, готові (`document.fonts.ready`). Бандл дизайну й
 * слоти вже чекає ініціалізатор (`ThemeService.init`). Не довше `SPLASH_MAX_MS` від старту
 * застосунку; лише перше завантаження сторінки.
 */
@Injectable({ providedIn: 'root' })
export class Splash {
  private readonly doc = inject(DOCUMENT);
  private readonly router = inject(Router);
  private readonly appRef = inject(ApplicationRef);
  private readonly translate = inject(TranslateService);
  private started = false;

  /** Сховати екран, коли сторінка готова (або за `SPLASH_MAX_MS`). Повторний виклик — нічого. */
  hideWhenReady(): Promise<void> {
    if (this.started) return Promise.resolve();
    this.started = true;
    const start = performance.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const max = new Promise<void>((resolve) => (timer = setTimeout(resolve, SPLASH_MAX_MS)));
    return Promise.race([this.ready().catch(() => undefined), max]).then(() => {
      clearTimeout(timer);
      this.hide(performance.now() - start);
    });
  }

  private async ready(): Promise<void> {
    await firstValueFrom(
      this.router.events.pipe(
        filter(
          (e) =>
            e instanceof NavigationEnd ||
            e instanceof NavigationCancel ||
            e instanceof NavigationError,
        ),
      ),
    );
    await firstValueFrom(this.translate.get('common.loading'));
    await this.appRef.whenStable();
    // Кадр після рендера: браузер уже попросив шрифти, які сторінка вжила.
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    await this.doc.fonts?.ready;
  }

  private hide(elapsed: number): void {
    const root = this.doc.documentElement;
    const splash = this.doc.getElementById(SPLASH_ID);
    this.doc.querySelector('nri-root')?.removeAttribute('aria-busy');
    const quick =
      elapsed < SPLASH_QUICK_MS ||
      !!this.doc.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    root.classList.remove(SPLASH_LOADING_CLASS);
    if (!splash) return;
    if (quick) {
      splash.remove();
      return;
    }
    root.classList.add(SPLASH_FADING_CLASS);
    setTimeout(() => {
      splash.remove();
      root.classList.remove(SPLASH_FADING_CLASS);
    }, SPLASH_FADE_MS + 50);
  }
}
