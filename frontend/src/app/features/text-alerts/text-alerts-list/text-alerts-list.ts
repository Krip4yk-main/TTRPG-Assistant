import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  inject,
  signal,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { TranslatePipe } from '@ngx-translate/core';
import { toApiError } from '../../../core/api/api-error';
import { AuthStore } from '../../../core/auth/auth.store';
import { formatDateTime, viewerTimeZone } from '../../../core/i18n/dates';
import { focusFieldFromFragment } from '../../../core/text-alerts/focus-field';
import { MyTextAlertsStore } from '../../../core/text-alerts/my-text-alerts.store';
import {
  textAlertLink,
  textAlertLinkKey,
  textAlertMessageKey,
} from '../../../core/text-alerts/text-alert-link';

/** Розділ налаштувань «Попередження про тексти»: видно лише тоді, коли є чинні. */
@Component({
  selector: 'nri-text-alerts-list',
  imports: [RouterLink, MatButtonModule, TranslatePipe],
  templateUrl: './text-alerts-list.html',
  styleUrl: './text-alerts-list.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[class.empty]': 'items().length === 0 && !message()' },
})
export class TextAlertsList {
  private readonly store = inject(MyTextAlertsStore);
  private readonly auth = inject(AuthStore);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);

  protected readonly items = this.store.items;
  protected readonly busy = signal(false);
  protected readonly message = signal<string | null>(null);
  protected readonly error = signal<string | null>(null);

  protected readonly link = textAlertLink;
  protected readonly linkKey = textAlertLinkKey;
  protected readonly messageKey = textAlertMessageKey;

  constructor() {
    focusFieldFromFragment(() => this.items().length > 0, {
      'text-alerts': '#text-alerts-title',
    });
  }

  protected date(iso: string): string {
    return formatDateTime(iso, viewerTimeZone(this.auth.me()));
  }

  protected async falseAlarm(id: number): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.message.set(null);
    this.error.set(null);
    try {
      await this.store.markFalse(id);
      this.message.set('textAlerts.marked');
      // Рядок (а то й розділ) зник разом із кнопкою — фокус на повідомлення.
      afterNextRender(
        () => this.host.nativeElement.querySelector<HTMLElement>('.message')?.focus(),
        { injector: this.injector },
      );
    } catch (err) {
      const { code } = toApiError(err);
      if (code !== 'UNAUTHENTICATED') this.error.set(`errors.${code}`);
    } finally {
      this.busy.set(false);
    }
  }
}
