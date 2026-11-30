import { ChangeDetectionStrategy, Component, inject, input, signal } from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MatDatepickerModule } from '@angular/material/datepicker';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { TranslatePipe } from '@ngx-translate/core';
import {
  DEFAULT_TIMEZONE,
  LEGAL_DOCS,
  MIN_REGISTRATION_AGE,
  completeProfileSchema,
  safeDefaultTimezone,
  selectableTimezones,
  type ErrorCode,
} from '@nri/shared';
import { firstValueFrom } from 'rxjs';
import { toApiError } from '../../../core/api/api-error';
import { AuthApi } from '../../../core/auth/auth.api';
import { AuthStore } from '../../../core/auth/auth.store';
import { safeReturnTo } from '../../../core/auth/return-to';
import { LegalNoticeStore } from '../../../core/legal/legal-notice.store';
import { provideUkDates, toIsoDate } from '../../../core/i18n/dates';
import {
  eagerErrorState,
  minAgeValidatorFor,
  nicknameValidator,
  timezoneValidator,
} from '../../../shared/forms/profile-validators';

/** Пояс браузера за замовчуванням (заблокований → `Europe/Kyiv`). */
function defaultTimezone(): string {
  try {
    return safeDefaultTimezone(Intl.DateTimeFormat().resolvedOptions().timeZone);
  } catch {
    return DEFAULT_TIMEZONE;
  }
}

/** Пояси для вибору: з `Intl`, з правильними назвами (`Europe/Kyiv`) і без заблокованих. */
function supportedTimezones(): string[] {
  try {
    return selectableTimezones(Intl.supportedValuesOf('timeZone'));
  } catch {
    return [DEFAULT_TIMEZONE];
  }
}

@Component({
  selector: 'nri-complete-profile',
  imports: [
    ReactiveFormsModule,
    RouterLink,
    MatButtonModule,
    MatCheckboxModule,
    MatDatepickerModule,
    MatFormFieldModule,
    MatInputModule,
    TranslatePipe,
  ],
  providers: [provideUkDates()],
  templateUrl: './complete-profile.html',
  styleUrl: './complete-profile.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class CompleteProfile {
  private readonly api = inject(AuthApi);
  private readonly auth = inject(AuthStore);
  private readonly router = inject(Router);
  private readonly legalNotice = inject(LegalNoticeStore);

  /** `?returnTo=/path` — звідки почали вхід (у адресі, тож переживає перезавантаження). */
  readonly returnTo = input<string>();

  private readonly timezoneControl = new FormControl(defaultTimezone(), {
    nonNullable: true,
    validators: [Validators.required, timezoneValidator],
  });

  readonly form = new FormGroup({
    nickname: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, nicknameValidator],
    }),
    birthDate: new FormControl<Date | null>(null, [
      Validators.required,
      minAgeValidatorFor(() => this.timezoneControl.value),
    ]),
    timezone: this.timezoneControl,
    legal: new FormControl(false, { nonNullable: true, validators: [Validators.requiredTrue] }),
  });

  protected readonly minAge = MIN_REGISTRATION_AGE;
  protected readonly maxBirthDate = new Date();
  protected readonly timezones = supportedTimezones();
  protected readonly errorState = eagerErrorState;
  protected readonly submitting = signal(false);
  /** Загальна помилка форми (не прив'язана до поля). */
  protected readonly formError = signal<ErrorCode | null>(null);
  /** Сигнал статусу форми — щоб OnPush-шаблон оновлював кнопку. */
  protected readonly status = toSignal(this.form.statusChanges, { initialValue: this.form.status });

  constructor() {
    // Вік залежить від поясу («сьогодні» у поясі користувача): перевіряємо заново.
    this.form.controls.timezone.valueChanges
      .pipe(takeUntilDestroyed())
      .subscribe(() => this.form.controls.birthDate.updateValueAndValidity());
  }

  async submit(): Promise<void> {
    if (this.form.invalid || this.submitting()) return;
    const raw = this.form.getRawValue();
    const parsed = completeProfileSchema.safeParse({
      nickname: raw.nickname.trim(),
      birthDate: raw.birthDate ? toIsoDate(raw.birthDate) : '',
      timezone: raw.timezone,
      acceptedLegal: { terms: LEGAL_DOCS.terms, privacy: LEGAL_DOCS.privacy },
    });
    if (!parsed.success) {
      this.formError.set('VALIDATION');
      return;
    }

    this.submitting.set(true);
    this.formError.set(null);
    try {
      const me = await firstValueFrom(this.api.completeProfile(parsed.data));
      this.auth.setMe(me);
      // Щойно прийняте не нагадуємо; інша редакція на сервері (оновлення) — плашка попросить.
      if (!me.legalPending?.length) this.legalNotice.dismiss();
      await this.router.navigateByUrl(safeReturnTo(this.returnTo()) ?? '/');
    } catch (err) {
      const { code } = toApiError(err);
      if (code === 'NICKNAME_TAKEN' || code === 'NICKNAME_NOT_ALLOWED') {
        const nickname = this.form.controls.nickname;
        const error = code === 'NICKNAME_TAKEN' ? { taken: true } : { notAllowed: true };
        nickname.setErrors({ ...nickname.errors, ...error });
        nickname.markAsTouched();
      } else if (code === 'AGE_TOO_LOW') {
        // Бекенд відхилив реєстрацію й знищив сесію.
        this.auth.setMe(null);
        await this.router.navigate(['/login'], { queryParams: { error: 'AGE_TOO_LOW' } });
      } else if (code !== 'UNAUTHENTICATED') {
        // 401 обробляє authInterceptor (очищення стану й перехід на /login).
        this.formError.set(code);
      }
    } finally {
      this.submitting.set(false);
    }
  }
}
