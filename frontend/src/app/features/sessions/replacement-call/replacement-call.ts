import { ChangeDetectionStrategy, Component, inject, input, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { TranslatePipe } from '@ngx-translate/core';
import type { ReplacementStatusDto } from '@nri/shared';
import { firstValueFrom } from 'rxjs';
import { ReplacementsApi } from '../../../core/sessions/replacements.api';

/**
 * «Покликати на заміну» (План 74) під сесією, що скоро: стан питає сам (кнопка — лише коли
 * можна; уже кликали — скільки запрошено). Запрошення бачать лише ті, хто на це погодився;
 * майстер — лише тих, хто відгукнувся (заявки з позначкою «на заміну»).
 */
@Component({
  selector: 'nri-replacement-call',
  imports: [MatButtonModule, MatIconModule, TranslatePipe],
  templateUrl: './replacement-call.html',
  styleUrl: './replacement-call.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ReplacementCall {
  private readonly api = inject(ReplacementsApi);

  readonly sessionId = input.required<number>();

  protected readonly status = signal<ReplacementStatusDto | null>(null);
  protected readonly busy = signal(false);
  /** Результат останнього виклику: скільки запрошено; 0 — нікого. */
  protected readonly result = signal<number | null>(null);
  protected readonly failed = signal(false);

  constructor() {
    queueMicrotask(() => void this.load());
  }

  private async load(): Promise<void> {
    try {
      this.status.set(await firstValueFrom(this.api.status(this.sessionId())));
    } catch {
      this.status.set(null); // Стан не відомий — кнопки не показуємо.
    }
  }

  protected async call(): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.failed.set(false);
    try {
      const res = await firstValueFrom(this.api.call(this.sessionId()));
      this.result.set(res.invited);
      this.status.set(res.status);
    } catch {
      this.failed.set(true);
      await this.load();
    } finally {
      this.busy.set(false);
    }
  }
}
