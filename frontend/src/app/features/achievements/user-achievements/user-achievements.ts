import {
  ChangeDetectionStrategy,
  Component,
  effect,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { RouterLink } from '@angular/router';
import { TranslatePipe } from '@ngx-translate/core';
import { shownAchievements, type AchievementDto } from '@nri/shared';
import { firstValueFrom } from 'rxjs';
import { AchievementsApi } from '../../../core/achievements/achievements.api';
import { toApiError } from '../../../core/api/api-error';
import { AchievementCard } from '../achievement-card/achievement-card';

/** Усі ачівки людини (`/users/:publicId/achievements`). Сховано або людини немає — «не знайдено». */
@Component({
  selector: 'nri-user-achievements',
  imports: [MatButtonModule, RouterLink, TranslatePipe, AchievementCard],
  templateUrl: './user-achievements.html',
  styleUrl: '../my-achievements/my-achievements.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class UserAchievements {
  private readonly api = inject(AchievementsApi);

  /** `:publicId` з маршруту. */
  readonly publicId = input.required<string>();

  protected readonly state = signal<'loading' | 'ready' | 'notFound' | 'error'>('loading');
  protected readonly items = signal<AchievementDto[]>([]);
  private seq = 0;

  constructor() {
    effect(() => {
      const id = this.publicId();
      untracked(() => void this.load(id));
    });
  }

  protected retry(): void {
    void this.load(this.publicId());
  }

  private async load(id: string): Promise<void> {
    const seq = ++this.seq;
    this.state.set('loading');
    try {
      const { items } = await firstValueFrom(this.api.ofUser(id));
      if (seq !== this.seq) return;
      this.items.set(shownAchievements(items));
      this.state.set('ready');
    } catch (err) {
      if (seq === this.seq) {
        this.state.set(toApiError(err).code === 'NOT_FOUND' ? 'notFound' : 'error');
      }
    }
  }
}
