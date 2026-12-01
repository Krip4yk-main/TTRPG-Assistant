import { inject, Injectable } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router } from '@angular/router';
import { THEME_IDS, type ThemeId } from '@nri/shared';
import { ThemeService } from './theme.service';

/**
 * Дизайн відкритої сторінки — профілю людини чи гри. Діє, лише доки відкрито саме цю адресу
 * (запит і якір не рахуються): перехід деінде одразу повертає власний дизайн глядача, тож
 * гість ніде більше не бачить дизайнів поза `GUEST_THEMES`.
 */
@Injectable({ providedIn: 'root' })
export class PageDesign {
  private readonly router = inject(Router);
  private readonly themes = inject(ThemeService);
  private path: string | null = null;

  constructor() {
    this.router.events.pipe(takeUntilDestroyed()).subscribe((e) => {
      if (e instanceof NavigationEnd && pathOf(e.urlAfterRedirects) !== this.path) this.clear();
    });
  }

  /** Дизайн відкритої сторінки; немає чи невідомий (новіший сервер) — власний глядача. */
  offer(id: string | null | undefined): void {
    const known: ThemeId | null = THEME_IDS.find((t) => t === id) ?? null;
    this.path = known ? pathOf(this.router.url) : null;
    this.themes.setPageDesign(known);
  }

  private clear(): void {
    if (this.path === null) return;
    this.path = null;
    this.themes.setPageDesign(null);
  }
}

const pathOf = (url: string): string => url.split(/[?#]/)[0]!;
