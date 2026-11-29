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
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatRadioModule } from '@angular/material/radio';
import { TranslatePipe } from '@ngx-translate/core';
import { APPLICATION_BAN_SCOPES, type ApplicationBanScope, type ApplicationDto } from '@nri/shared';
import { toApiError } from '../../../core/api/api-error';
import { blockErrorKey } from '../../../core/members/block-error';

export interface BanDialogData {
  /** Заявник: ім'я для показу й id профілю. */
  name: string;
  publicId: string;
  /** Запит блокування (його робить сторінка). */
  send: (scope: ApplicationBanScope) => Promise<ApplicationDto>;
}

export interface BanDialogResult {
  scope: ApplicationBanScope;
  application: ApplicationDto;
}

/**
 * «Заблокувати» заявника: у цій грі чи в усіх іграх майстра, з наслідком кожного вибору. Помилку
 * видно тут же; заявку встигли відкликати чи вирішити (409) — нікого не заблоковано, і діалог
 * веде на профіль людини. Закривається з `BanDialogResult` лише після успіху.
 */
@Component({
  selector: 'nri-ban-dialog',
  imports: [RouterLink, MatButtonModule, MatDialogModule, MatRadioModule, TranslatePipe],
  templateUrl: './ban-dialog.html',
  styleUrl: './ban-dialog.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class BanDialog {
  protected readonly data = inject<BanDialogData>(MAT_DIALOG_DATA);
  private readonly ref = inject<MatDialogRef<BanDialog, BanDialogResult>>(MatDialogRef);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);

  protected readonly scopes = APPLICATION_BAN_SCOPES;
  /** Найменший наслідок — за замовчуванням. */
  protected readonly scope = signal<ApplicationBanScope>('game');
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  /** Заявку вже закрито: блокувати з неї не можна. */
  protected readonly closed = signal(false);

  protected async submit(): Promise<void> {
    if (this.busy()) return;
    const scope = this.scope();
    this.busy.set(true);
    this.error.set(null);
    this.ref.disableClose = true;
    try {
      const application = await this.data.send(scope);
      this.ref.close({ scope, application });
    } catch (err) {
      const { code } = toApiError(err);
      if (code === 'UNAUTHENTICATED') {
        this.ref.close();
      } else if (code === 'APPLICATION_CLOSED') {
        this.closed.set(true);
        // Кнопки «Заблокувати» вже немає — фокус на шлях далі.
        afterNextRender(
          () => this.host.nativeElement.querySelector<HTMLElement>('.to-profile')?.focus(),
          { injector: this.injector },
        );
      } else {
        this.error.set(blockErrorKey(err));
      }
    } finally {
      this.ref.disableClose = false;
      this.busy.set(false);
    }
  }
}
