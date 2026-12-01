import {
  ChangeDetectionStrategy,
  Component,
  type OnInit,
  inject,
  input,
  signal,
} from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { TranslatePipe } from '@ngx-translate/core';
import {
  GUEST_REPORT_CONTACT_MAX,
  GUEST_REPORT_REASONS,
  GUEST_REPORT_URL_MAX,
  MODERATION_TEXT_MAX,
  type GuestReportReason,
} from '@nri/shared';
import { firstValueFrom } from 'rxjs';
import { toApiError } from '../../core/api/api-error';
import { GuestReportsApi } from '../../core/moderation/guest-reports.api';

const text = (max: number, min = 1) =>
  new FormControl('', {
    nonNullable: true,
    validators: [Validators.required, Validators.minLength(min), Validators.maxLength(max)],
  });

/** Звернення без акаунта: авторське право, безпека дітей, дані, інше. `page` — з адреси. */
@Component({
  selector: 'nri-report-page',
  imports: [
    ReactiveFormsModule,
    RouterLink,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
    MatSelectModule,
    TranslatePipe,
  ],
  templateUrl: './report-page.html',
  styleUrl: './report-page.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ReportPage implements OnInit {
  private readonly api = inject(GuestReportsApi);

  /** `?page=/games/7` — звідки прийшли; лише шлях цього сайту. */
  readonly page = input<string>();

  protected readonly reasons = GUEST_REPORT_REASONS;
  protected readonly max = MODERATION_TEXT_MAX;
  protected readonly form = new FormGroup({
    reason: new FormControl<GuestReportReason | null>(null, { validators: Validators.required }),
    pageUrl: text(GUEST_REPORT_URL_MAX),
    message: text(MODERATION_TEXT_MAX, 10),
    contact: text(GUEST_REPORT_CONTACT_MAX, 3),
    website: new FormControl('', { nonNullable: true }),
  });
  protected readonly busy = signal(false);
  protected readonly sent = signal(false);
  protected readonly error = signal<string | null>(null);

  ngOnInit(): void {
    const page = this.page();
    if (page && /^\/(?!\/)/.test(page)) {
      this.form.controls.pageUrl.setValue(new URL(page, location.origin).href);
    }
  }

  protected async submit(): Promise<void> {
    if (this.busy()) return;
    this.error.set(null);
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }
    const { reason, website, ...rest } = this.form.getRawValue();
    this.busy.set(true);
    try {
      await firstValueFrom(
        this.api.submit({ reason: reason!, ...rest, ...(website ? { website } : {}) }),
      );
      this.sent.set(true);
    } catch (err) {
      this.error.set(`errors.${toApiError(err).code}`);
    } finally {
      this.busy.set(false);
    }
  }
}
