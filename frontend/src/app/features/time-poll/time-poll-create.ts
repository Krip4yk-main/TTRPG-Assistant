import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { TranslatePipe } from '@ngx-translate/core';
import {
  TIME_POLL_DAYS_MAX,
  TIME_POLL_TITLE_MAX,
  localDate,
  safeDefaultTimezone,
} from '@nri/shared';
import { firstValueFrom } from 'rxjs';
import { toApiError } from '../../core/api/api-error';
import { AuthStore } from '../../core/auth/auth.store';
import { TimePollsApi, addDays, writeTimePollKeys } from './time-poll-store';
import { SelectSearch } from '../../shared/forms/select-search/select-search';

/** `/time`: нове опитування «Спільний час» без входу. */
@Component({
  selector: 'nri-time-poll-create',
  imports: [
    SelectSearch,
    ReactiveFormsModule,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
    MatSelectModule,
    TranslatePipe,
  ],
  templateUrl: './time-poll-create.html',
  styleUrl: './time-poll.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TimePollCreate {
  private readonly api = inject(TimePollsApi);
  private readonly router = inject(Router);

  /** Пояс акаунта чи браузера. */
  protected readonly timezone = safeDefaultTimezone(
    inject(AuthStore).me()?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
  );
  protected readonly today = localDate(new Date(), this.timezone);
  protected readonly lastStart = addDays(this.today, 60);
  protected readonly titleMax = TIME_POLL_TITLE_MAX;
  protected readonly dayOptions = Array.from({ length: TIME_POLL_DAYS_MAX }, (_, i) => i + 1);
  protected readonly hours = Array.from({ length: 25 }, (_, i) => i);

  protected readonly form = new FormGroup({
    title: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.maxLength(TIME_POLL_TITLE_MAX)],
    }),
    startDate: new FormControl(this.today, { nonNullable: true, validators: Validators.required }),
    days: new FormControl(7, { nonNullable: true }),
    fromHour: new FormControl(16, { nonNullable: true }),
    toHour: new FormControl(23, { nonNullable: true }),
  });
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);

  protected hourLabel(h: number): string {
    return `${String(h).padStart(2, '0')}:00`;
  }

  protected async submit(): Promise<void> {
    if (this.busy()) return;
    this.error.set(null);
    const v = this.form.getRawValue();
    if (this.form.invalid || !v.title.trim()) {
      this.form.markAllAsTouched();
      return;
    }
    if (v.toHour <= v.fromHour) {
      this.error.set('timePoll.create.hoursOrder');
      return;
    }
    if (v.startDate < this.today || v.startDate > this.lastStart) {
      this.error.set('timePoll.create.dateRange');
      return;
    }
    this.busy.set(true);
    try {
      const { token, adminKey } = await firstValueFrom(
        this.api.create({ ...v, title: v.title.trim(), timezone: this.timezone }),
      );
      writeTimePollKeys(token, { adminKey });
      await this.router.navigate(['/time', token], { queryParams: { created: 1 } });
    } catch (err) {
      this.error.set(`errors.${toApiError(err).code}`);
    } finally {
      this.busy.set(false);
    }
  }
}
