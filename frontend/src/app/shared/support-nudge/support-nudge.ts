import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { RouterLink } from '@angular/router';
import { TranslatePipe } from '@ngx-translate/core';
import { SUPPORT_PAGE_URL, SupportNudgeStore } from '../../core/support/support';

/**
 * Тихий рядок «Підтримати» (План 71). `game` — на сторінці гри після вдалої гри, з «Сховати»
 * на 30 днів; `quiet` — у налаштуваннях акаунта, без «Сховати». Без посилання на «Базу» — нічого.
 */
@Component({
  selector: 'nri-support-nudge',
  imports: [MatButtonModule, RouterLink, TranslatePipe],
  templateUrl: './support-nudge.html',
  styleUrl: './support-nudge.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SupportNudge {
  private readonly store = inject(SupportNudgeStore);
  private readonly url = inject(SUPPORT_PAGE_URL);

  readonly mode = input<'game' | 'quiet'>('game');

  protected readonly visible = computed(
    () => !!this.url && (this.mode() === 'quiet' || !this.store.hidden()),
  );

  protected hide(): void {
    this.store.hide();
  }
}
