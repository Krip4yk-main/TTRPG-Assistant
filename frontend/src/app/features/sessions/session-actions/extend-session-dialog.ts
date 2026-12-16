import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatSelectModule } from '@angular/material/select';
import { TranslatePipe } from '@ngx-translate/core';
import { SESSION_DURATION_MAX, autoFinishTime, type SessionDto } from '@nri/shared';
import { firstValueFrom } from 'rxjs';
import { toApiError } from '../../../core/api/api-error';
import { formatHours } from '../../../core/i18n/duration';
import { SessionsApi } from '../../../core/sessions/sessions.api';
import { momentAfter } from './moment-after';

export interface ExtendSessionDialogData {
  session: SessionDto;
  /** Дата й час сесії для заголовка (уже відформатовані). */
  when: string;
  /** Пояс глядача — для нового часу завершення. */
  viewerTimezone: string;
}

const STEP = 30;

/**
 * «Продовжити сесію», що йде (лише майстер): на 30 хв, 1 год, 1,5 год… — разом не довше 12 год.
 * Показує новий кінець і, якщо діє автоматика, новий час автозавершення. Закривається з
 * оновленою `SessionDto`.
 */
@Component({
  selector: 'nri-extend-session-dialog',
  imports: [
    ReactiveFormsModule,
    MatButtonModule,
    MatDialogModule,
    MatFormFieldModule,
    MatSelectModule,
    TranslatePipe,
  ],
  templateUrl: './extend-session-dialog.html',
  styleUrl: './extend-session-dialog.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ExtendSessionDialog {
  protected readonly data = inject<ExtendSessionDialogData>(MAT_DIALOG_DATA);
  private readonly ref = inject<MatDialogRef<ExtendSessionDialog, SessionDto>>(MatDialogRef);
  private readonly api = inject(SessionsApi);

  protected readonly options = Array.from(
    { length: Math.max(0, (SESSION_DURATION_MAX - this.data.session.durationMinutes) / STEP) },
    (_, i) => (i + 1) * STEP,
  );
  protected readonly form = new FormGroup({
    minutes: new FormControl(STEP, { nonNullable: true }),
  });
  protected readonly minutes = this.form.controls.minutes;
  private readonly picked = toSignal(this.minutes.valueChanges, { initialValue: STEP });
  protected readonly submitting = signal(false);
  protected readonly error = signal<string | null>(null);

  protected label(m: number): string {
    return formatHours(m);
  }

  private at(extra: number, auto: boolean): string {
    const s = this.data.session;
    const iso = auto
      ? autoFinishTime(s.startsAt, s.durationMinutes + extra).toISOString()
      : new Date(Date.parse(s.startsAt) + (s.durationMinutes + extra) * 60_000).toISOString();
    return momentAfter(iso, s.startsAt, this.data.viewerTimezone);
  }

  protected endsAt(): string {
    return this.at(this.picked(), false);
  }

  /** Новий час автозавершення; `null` — автоматика цієї сесії не веде. */
  protected autoAt(): string | null {
    return this.data.session.autoFinishAt ? this.at(this.picked(), true) : null;
  }

  protected async submit(): Promise<void> {
    if (this.submitting() || this.options.length === 0) return;
    this.error.set(null);
    this.submitting.set(true);
    try {
      const dto = await firstValueFrom(
        this.api.extend(this.data.session.id, { minutes: this.minutes.value }),
      );
      this.ref.close(dto);
    } catch (err) {
      const { code } = toApiError(err);
      if (code !== 'UNAUTHENTICATED') this.error.set(`errors.${code}`);
      this.submitting.set(false);
    }
  }

  protected cancel(): void {
    this.ref.close();
  }
}
