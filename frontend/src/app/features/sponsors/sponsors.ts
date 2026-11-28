import { ChangeDetectionStrategy, Component } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { RouterLink } from '@angular/router';
import { TranslatePipe } from '@ngx-translate/core';

/** Промо-картинка (ассети `assets/promo/`): WebP у двох розмірах і PNG-запасний варіант. */
export const SPONSORS_PROMO = {
  webpSrcset:
    'assets/promo/nri-promo-1920x1080.webp 1920w, assets/promo/nri-promo-3840x2160.webp 3840w',
  png: 'assets/promo/nri-promo-1920x1080.png',
  width: 1920,
  height: 1080,
  // Рамка сторінки — не ширша за --nri-content-max-width (960px), на вужчих екранах — на всю ширину.
  sizes: '(max-width: 960px) 100vw, 960px',
} as const;

/** Контакт для спонсорів. */
export const SPONSORS_CONTACT = { label: 't.me/krip4yk', href: 'https://t.me/krip4yk' } as const;

/**
 * Сторінка для спонсорів. Зараз — лише промо й контакт; кожен блок — окрема `<section>`,
 * тож майбутній «План витрат на рік» додається поруч новою секцією. Список спонсорів — окрема
 * сторінка `/sponsors/list` (посилання «Наші спонсори»).
 */
@Component({
  selector: 'nri-sponsors',
  imports: [MatButtonModule, RouterLink, TranslatePipe],
  templateUrl: './sponsors.html',
  styleUrl: './sponsors.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class Sponsors {
  protected readonly promo = SPONSORS_PROMO;
  protected readonly contact = SPONSORS_CONTACT;
}
