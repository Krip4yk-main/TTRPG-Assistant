import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import {
  type AbstractControl,
  FormControl,
  FormGroup,
  ReactiveFormsModule,
  type ValidationErrors,
  Validators,
} from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { TranslatePipe } from '@ngx-translate/core';
import {
  type AdminSponsorDto,
  type AdminSponsorPatchInput,
  IMAGE_URL_INVALID_REASONS,
  SPONSOR_DESCRIPTION_MAX,
  SPONSOR_NAME_MAX,
  SPONSOR_URL_MAX,
} from '@nri/shared';
import { debounceTime, firstValueFrom, map, type Observable } from 'rxjs';
import { toApiError } from '../../../../core/api/api-error';
import { AdminApi } from '../../../../core/moderation/admin.api';
import { SponsorLogo } from '../../../sponsors/sponsor-logo/sponsor-logo';

/** Дані діалогу: `sponsor` — редагування, немає — новий спонсор (чернетка в кінці списку). */
export interface SponsorDialogData {
  sponsor?: AdminSponsorDto;
}

type Field = 'name' | 'description' | 'logoUrl' | 'websiteUrl';
const FIELDS: readonly Field[] = ['name', 'description', 'logoUrl', 'websiteUrl'];

function trimmedRequired(control: AbstractControl<string>): ValidationErrors | null {
  return control.value.trim() ? null : { required: true };
}

/** Порожній рядок чи коректне посилання https (як `z.url({ protocol: /^https$/ })`). */
function isHttpsUrl(value: string): boolean {
  try {
    return new URL(value).protocol === 'https:';
  } catch {
    return false;
  }
}

function httpsUrl(control: AbstractControl<string>): ValidationErrors | null {
  const value = control.value.trim();
  return !value || isHttpsUrl(value) ? null : { https: true };
}

/** Попередній перегляд — лише для коректного посилання https. */
function previewUrl(value: string): string | null {
  const v = value.trim();
  return v && isHttpsUrl(v) ? v : null;
}

/**
 * Додавання й редагування спонсора (адмін+): назва, опис, посилання на логотип (з живим
 * попереднім переглядом) і на сайт. PATCH — лише зі зміненими полями (кожен `logoUrl` у тілі
 * перевіряється сервером і рахується в ліміт перевірок картинок); без змін — без запиту.
 */
@Component({
  selector: 'nri-admin-sponsor-dialog',
  imports: [
    ReactiveFormsModule,
    MatButtonModule,
    MatDialogModule,
    MatFormFieldModule,
    MatInputModule,
    TranslatePipe,
    SponsorLogo,
  ],
  templateUrl: './sponsor-dialog.html',
  styleUrl: './sponsor-dialog.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SponsorDialog {
  protected readonly data = inject<SponsorDialogData>(MAT_DIALOG_DATA);
  private readonly ref = inject<MatDialogRef<SponsorDialog, AdminSponsorDto>>(MatDialogRef);
  private readonly api = inject(AdminApi);

  protected readonly isNew = !this.data.sponsor;
  protected readonly nameMax = SPONSOR_NAME_MAX;
  protected readonly descriptionMax = SPONSOR_DESCRIPTION_MAX;
  protected readonly urlMax = SPONSOR_URL_MAX;

  protected readonly form = new FormGroup({
    name: new FormControl(this.data.sponsor?.name ?? '', {
      nonNullable: true,
      validators: [trimmedRequired, Validators.maxLength(SPONSOR_NAME_MAX)],
    }),
    description: new FormControl(this.data.sponsor?.description ?? '', {
      nonNullable: true,
      validators: [trimmedRequired, Validators.maxLength(SPONSOR_DESCRIPTION_MAX)],
    }),
    logoUrl: new FormControl(this.data.sponsor?.logoUrl ?? '', {
      nonNullable: true,
      validators: [trimmedRequired, Validators.maxLength(SPONSOR_URL_MAX), httpsUrl],
    }),
    websiteUrl: new FormControl(this.data.sponsor?.websiteUrl ?? '', {
      nonNullable: true,
      validators: [Validators.maxLength(SPONSOR_URL_MAX), httpsUrl],
    }),
  });
  protected readonly c = this.form.controls;

  /** Логотип для попереднього перегляду (з невеликою затримкою під час набору). */
  protected readonly preview = toSignal(
    this.c.logoUrl.valueChanges.pipe(debounceTime(400), map(previewUrl)),
    { initialValue: previewUrl(this.c.logoUrl.value) },
  );
  protected readonly previewName = toSignal(this.c.name.valueChanges, {
    initialValue: this.c.name.value,
  });

  protected readonly submitting = signal(false);
  protected readonly error = signal<string | null>(null);
  protected async submit(): Promise<void> {
    if (this.submitting()) return;
    this.error.set(null);
    // Помилки сервера з минулої спроби не блокують повтор (напр. логотип був недоступний).
    for (const field of FIELDS) {
      if (this.c[field].hasError('server')) this.c[field].updateValueAndValidity();
    }
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }
    const request = this.request();
    if (!request) {
      this.ref.close();
      return;
    }
    this.submitting.set(true);
    try {
      this.ref.close(await firstValueFrom(request));
    } catch (err) {
      this.showError(err);
      this.submitting.set(false);
    }
  }

  protected cancel(): void {
    this.ref.close();
  }

  /** Помилка сервера біля поля (ключ i18n у `server`); зміна значення прибирає її валідаторами. */
  private setFieldErrors(errors: Partial<Record<Field, string>>): void {
    for (const [field, key] of Object.entries(errors) as [Field, string][]) {
      const control = this.c[field];
      control.setErrors({ ...control.errors, server: key });
      control.markAsTouched();
    }
  }

  private showError(err: unknown): void {
    const { code, details } = toApiError(err);
    const d = (details ?? {}) as { field?: unknown; reason?: unknown };
    if (code === 'IMAGE_URL_INVALID' && d.field === 'websiteUrl') {
      // Сайт не завантажується — лише правила адреси (https, публічна, стандартний порт).
      this.setFieldErrors({ websiteUrl: 'admin.sponsors.errors.websiteUrl' });
    } else if (code === 'IMAGE_URL_INVALID') {
      const reason = (IMAGE_URL_INVALID_REASONS as readonly unknown[]).includes(d.reason)
        ? (d.reason as string)
        : 'unreachable';
      this.setFieldErrors({ logoUrl: `errors.imageUrl.${reason}` });
    } else if (code === 'RATE_LIMITED') {
      this.error.set(
        d.reason === 'busy' ? 'admin.sponsors.errors.busy' : 'admin.sponsors.errors.rateLimited',
      );
    } else if (code === 'VALIDATION' && Array.isArray(details)) {
      const fields: Partial<Record<Field, string>> = {};
      for (const issue of details as { path?: unknown[] }[]) {
        const field = issue.path?.[0];
        if (FIELDS.includes(field as Field))
          fields[field as Field] = 'admin.sponsors.errors.invalid';
      }
      if (Object.keys(fields).length) this.setFieldErrors(fields);
      else this.error.set('errors.VALIDATION');
    } else if (code !== 'UNAUTHENTICATED') {
      this.error.set(`errors.${code}`);
    }
  }

  /** Запит створення чи PATCH лише зі зміненими полями; `null` — змін немає. */
  private request(): Observable<AdminSponsorDto> | null {
    const name = this.c.name.value.trim();
    const description = this.c.description.value.trim();
    const logoUrl = this.c.logoUrl.value.trim();
    const websiteUrl = this.c.websiteUrl.value.trim() || null;
    const current = this.data.sponsor;
    if (!current) {
      return this.api.createSponsor({ name, description, logoUrl, websiteUrl });
    }
    const patch: AdminSponsorPatchInput = {};
    if (name !== current.name) patch.name = name;
    if (description !== current.description) patch.description = description;
    if (logoUrl !== current.logoUrl) patch.logoUrl = logoUrl;
    if (websiteUrl !== current.websiteUrl) patch.websiteUrl = websiteUrl;
    return Object.keys(patch).length ? this.api.updateSponsor(current.id, patch) : null;
  }
}
