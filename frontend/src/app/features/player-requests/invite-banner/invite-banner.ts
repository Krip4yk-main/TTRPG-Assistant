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
import { MatIconModule } from '@angular/material/icon';
import { TranslatePipe } from '@ngx-translate/core';
import type { InviteStatus } from '@nri/shared';
import { firstValueFrom } from 'rxjs';
import { PlayerRequestsApi } from '../../../core/player-requests/player-requests.api';

/** «Вас запрошено» на сторінці гри: заявку людина подає сама. Немає запрошення чи збій — нічого. */
@Component({
  selector: 'nri-invite-banner',
  imports: [MatButtonModule, MatIconModule, TranslatePipe],
  templateUrl: './invite-banner.html',
  styleUrl: './invite-banner.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class InviteBanner {
  private readonly api = inject(PlayerRequestsApi);

  readonly gameId = input.required<number>();

  protected readonly invite = signal<InviteStatus | null>(null);
  protected readonly busy = signal(false);
  protected readonly error = signal(false);
  /** Відхилено щойно, на цій сторінці. */
  protected readonly declined = signal(false);
  private seq = 0;

  constructor() {
    effect(() => {
      const id = this.gameId();
      untracked(() => void this.load(id));
    });
  }

  private async load(id: number): Promise<void> {
    const seq = ++this.seq;
    this.invite.set(null);
    this.error.set(false);
    this.declined.set(false);
    try {
      const r = await firstValueFrom(this.api.myInvite(id));
      if (seq === this.seq) this.invite.set(r.invite);
    } catch {
      // Банера немає.
    }
  }

  protected async decline(): Promise<void> {
    if (this.busy()) return;
    const seq = this.seq;
    this.busy.set(true);
    this.error.set(false);
    try {
      const r = await firstValueFrom(this.api.decline(this.gameId()));
      if (seq !== this.seq) return;
      this.invite.set(r.invite);
      this.declined.set(true);
    } catch {
      if (seq === this.seq) this.error.set(true);
    } finally {
      this.busy.set(false);
    }
  }
}
