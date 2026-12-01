import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { achievementDef } from '@nri/shared';
import { achievementNumber } from '../../../core/achievements/achievement-view';

/**
 * Знак ачівки: один малюнок (`public/achievement-marks/<icon>.svg`, маска) на медальйоні з матеріалу
 * чинного дизайну (токени `--nri-mark-*` і клас `.nri-mark` у `themes/<дизайн>/achievement.less`).
 * Лише вигляд: назву дає сусідній текст (`aria-hidden`).
 */
@Component({
  selector: 'nri-achievement-mark',
  templateUrl: './achievement-mark.html',
  styleUrl: './achievement-mark.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AchievementMark {
  /** Ключ ачівки; `null` — прихована («?»). */
  readonly key = input.required<string | null>();
  /** Ще не здобута. */
  readonly locked = input(false);

  private readonly def = computed(() => achievementDef(this.key() ?? ''));
  protected readonly icon = computed(() => {
    const d = this.def();
    return d ? `url("/achievement-marks/${d.icon}.svg")` : null;
  });
  protected readonly number = computed(() => achievementNumber(this.def()));
}
