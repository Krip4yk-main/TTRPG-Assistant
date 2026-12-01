import {
  ChangeDetectionStrategy,
  Component,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { RouterLink } from '@angular/router';
import { TranslatePipe } from '@ngx-translate/core';
import type { PlayAgainDto } from '@nri/shared';
import { firstValueFrom } from 'rxjs';
import { ChronicleApi } from '../../../core/chronicle/chronicle.api';

/**
 * «Зіграти ще» на сторінці завершеної гри: гравець, що грав, — «Хочу зіграти ще» (бачить лише
 * майстер); майстер — хто хоче й «Зіграти ще» (копія гри). Старий сервер чи збій — панелі немає.
 */
@Component({
  selector: 'nri-play-again',
  imports: [MatButtonModule, MatIconModule, RouterLink, TranslatePipe],
  templateUrl: './play-again.html',
  styleUrl: './play-again.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PlayAgain {
  private readonly api = inject(ChronicleApi);

  readonly gameId = input.required<number>();
  /** Майстер натиснув «Зіграти ще». */
  readonly clone = output<void>();

  protected readonly data = signal<PlayAgainDto | null>(null);
  protected readonly busy = signal(false);
  protected readonly message = signal<{ key: string; error: boolean } | null>(null);
  private seq = 0;

  constructor() {
    effect(() => {
      const id = this.gameId();
      untracked(() => void this.load(id));
    });
  }

  private async load(id: number): Promise<void> {
    const seq = ++this.seq;
    this.data.set(null);
    this.message.set(null);
    try {
      const d = await firstValueFrom(this.api.playAgain(id));
      if (seq === this.seq) this.data.set(d);
    } catch {
      // Панелі немає.
    }
  }

  protected async toggle(): Promise<void> {
    const d = this.data();
    if (!d || this.busy()) return;
    const seq = this.seq;
    this.busy.set(true);
    this.message.set(null);
    try {
      const next = await firstValueFrom(this.api.setPlayAgain(this.gameId(), !d.wished));
      if (seq !== this.seq) return;
      this.data.set(next);
      this.message.set({
        key: next.wished ? 'playAgain.saved' : 'playAgain.removed',
        error: false,
      });
    } catch {
      if (seq === this.seq) this.message.set({ key: 'playAgain.error', error: true });
    } finally {
      this.busy.set(false);
    }
  }
}
