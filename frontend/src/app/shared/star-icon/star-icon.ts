import { inject } from '@angular/core';
import { MatIconRegistry } from '@angular/material/icon';
import { DomSanitizer } from '@angular/platform-browser';

/** Ім'я іконки зірки рейтингу: `<mat-icon svgIcon="nri-star">`. */
export const STAR_ICON = 'nri-star';

/**
 * Зірка рейтингу — та сама фігура, що у виборі оцінки (StarRating) і в профілі (RatingSummary).
 * Шрифт іконок статичний і заливки не вміє, тому зірка — SVG: обводка поточним кольором,
 * заливка — `--nri-star-fill` дизайну (типово без заливки; див. styles.less).
 */
const STAR_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M12 2.8l2.85 5.78 6.38.93-4.62 4.5 1.09 6.35L12 17.36l-5.7 3 1.09-6.35-4.62-4.5 6.38-.93z"/></svg>';

/** Реєструє `nri-star` у MatIconRegistry (викликати в ініціалізаторі застосунку). */
export function registerStarIcon(): void {
  const sanitizer = inject(DomSanitizer);
  // Сталий рядок із цього файлу, не дані користувача.
  inject(MatIconRegistry).addSvgIconLiteral(STAR_ICON, sanitizer.bypassSecurityTrustHtml(STAR_SVG));
}
