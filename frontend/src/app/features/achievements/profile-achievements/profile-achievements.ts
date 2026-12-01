import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { RouterLink } from '@angular/router';
import { TranslatePipe } from '@ngx-translate/core';
import { shownAchievements, type ProfileAchievementsDto } from '@nri/shared';
import { achievementText, formatRarity } from '../../../core/achievements/achievement-view';
import { AchievementMark } from '../achievement-mark/achievement-mark';

/** Вітрина ачівок у профілі: до п'яти знаків і посилання на всі. */
@Component({
  selector: 'nri-profile-achievements',
  imports: [MatButtonModule, MatIconModule, RouterLink, TranslatePipe, AchievementMark],
  templateUrl: './profile-achievements.html',
  styleUrl: './profile-achievements.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ProfileAchievements {
  readonly achievements = input.required<ProfileAchievementsDto>();
  readonly publicId = input.required<string>();
  readonly isMe = input(false);

  protected readonly marks = computed(() =>
    shownAchievements(this.achievements().pinned).map((a) => ({
      key: a.key,
      text: achievementText(a.key),
      rarity: a.rarity === undefined ? null : formatRarity(a.rarity),
    })),
  );
  protected readonly link = computed(() =>
    this.isMe() ? ['/achievements'] : ['/users', this.publicId(), 'achievements'],
  );
}
