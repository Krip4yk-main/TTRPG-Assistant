import { DOCUMENT } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  Injector,
  afterNextRender,
  computed,
  inject,
  signal,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { TranslatePipe } from '@ngx-translate/core';
import { toApiError } from '../../../core/api/api-error';
import { MyTextAlertsStore } from '../../../core/text-alerts/my-text-alerts.store';
import {
  textAlertLink,
  textAlertLinkKey,
  textAlertMessageKey,
} from '../../../core/text-alerts/text-alert-link';

/**
 * Смуга під шапкою: збережений текст (чи нік) підозрілий. Показує найновіше попередження з
 * посиланням на поле, «Хибна тривога» й «Закрити»; коли їх кілька — ще й посилання на всі.
 */
@Component({
  selector: 'nri-text-alerts-banner',
  imports: [RouterLink, MatButtonModule, MatIconModule, TranslatePipe],
  templateUrl: './text-alerts-banner.html',
  styleUrl: './text-alerts-banner.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[class.empty]': '!alert()' },
})
export class TextAlertsBanner {
  private readonly store = inject(MyTextAlertsStore);
  private readonly document = inject(DOCUMENT);
  private readonly injector = inject(Injector);

  protected readonly alert = computed(() => this.store.visible()[0] ?? null);
  protected readonly total = computed(() => this.store.items().length);
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);

  protected readonly link = textAlertLink;
  protected readonly linkKey = textAlertLinkKey;
  protected readonly messageKey = textAlertMessageKey;

  protected close(): void {
    this.error.set(null);
    this.store.closeAll();
    this.focusMain();
  }

  protected async falseAlarm(id: number): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      await this.store.markFalse(id);
      if (!this.alert()) this.focusMain();
    } catch (err) {
      const { code } = toApiError(err);
      if (code !== 'UNAUTHENTICATED') this.error.set(`errors.${code}`);
    } finally {
      this.busy.set(false);
    }
  }

  /** Смуга зникла разом із кнопкою — фокус на вміст сторінки. */
  private focusMain(): void {
    afterNextRender(
      () => this.document.getElementById('main-content')?.focus({ preventScroll: true }),
      { injector: this.injector },
    );
  }
}
