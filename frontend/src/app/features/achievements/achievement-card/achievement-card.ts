import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { TranslatePipe } from '@ngx-translate/core';
import { achievementDef, type AchievementDto } from '@nri/shared';
import { achievementText, formatRarity } from '../../../core/achievements/achievement-view';
import { AchievementMark } from '../achievement-mark/achievement-mark';

/** Картка ачівки: знак, назва, умова; здобута — дата й рідкість, ні — прогрес; прихована — «?». */
@Component({
  selector: 'nri-achievement-card',
  imports: [TranslatePipe, AchievementMark],
  templateUrl: './achievement-card.html',
  styleUrl: './achievement-card.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AchievementCard {
  /** Ключ; `null` — прихована. */
  readonly key = input.required<string | null>();
  /** Здобута. */
  readonly earned = input<AchievementDto | null>(null);
  /** Скільки вже є (для ще не здобутої). */
  readonly have = input(0);
  /** Обмежена ачівка: скільки місць ще вільно (для ще не здобутої). */
  readonly left = input<number | undefined>(undefined);
  /** Рівень заголовка картки для читачів екрана: 2 — коли картки йдуть одразу під h1 сторінки. */
  readonly level = input<2 | 3>(3);

  protected readonly text = computed(() => achievementText(this.key() ?? ''));
  protected readonly places = computed(() => achievementDef(this.key() ?? '')?.limited?.places);
  protected readonly target = computed(() => achievementDef(this.key() ?? '')?.target ?? 1);
  protected readonly percent = computed(() => Math.min(100, (this.have() / this.target()) * 100));
  protected readonly rarity = computed(() => {
    const r = this.earned()?.rarity;
    return r === undefined ? null : formatRarity(r);
  });
  protected readonly date = computed(() => {
    const at = this.earned()?.earnedAt;
    return at
      ? new Intl.DateTimeFormat('uk-UA', { day: 'numeric', month: 'long', year: 'numeric' }).format(
          new Date(at),
        )
      : null;
  });
}
