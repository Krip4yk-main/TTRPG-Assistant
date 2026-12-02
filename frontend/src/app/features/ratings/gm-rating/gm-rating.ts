import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { MatIconModule } from '@angular/material/icon';
import { MatTooltip } from '@angular/material/tooltip';
import { TranslatePipe } from '@ngx-translate/core';
import { formatRating } from '../../../core/ratings/rating-format';
import { TapTooltip } from '../../../shared/tap-tooltip/tap-tooltip';

/**
 * Компактний загальний рейтинг майстра (картка й сторінка гри): «★ 4,6», а якщо оцінюють
 * переважно ті самі люди — «★ 4,6 · від постійних гравців (i)»: пояснення — підказкою за (i)
 * (наведення, фокус, на телефоні — натискання). Без рейтингу —
 * нічого або, з `showEmpty`, «ще немає рейтингу».
 */
@Component({
  selector: 'nri-gm-rating',
  imports: [MatIconModule, MatTooltip, TapTooltip, TranslatePipe],
  templateUrl: './gm-rating.html',
  styleUrl: './gm-rating.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class GmRating {
  readonly value = input.required<number | null>();
  readonly showEmpty = input(false);
  /** Рейтинг — «від постійних гравців». */
  readonly regulars = input<boolean | undefined>(false);
  /**
   * Кнопка (i) з поясненням. Вимикати там, де кнопка всередині іншого інтерактивного елемента
   * (варіант автодоповнення) — тоді пояснення лише для екранних читалок.
   */
  readonly hint = input(true);

  protected readonly text = computed(() => {
    const v = this.value();
    return v === null ? null : formatRating(v);
  });
}
