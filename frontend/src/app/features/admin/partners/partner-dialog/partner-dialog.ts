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
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { TranslatePipe } from '@ngx-translate/core';
import {
  type AdminPartnerDto,
  type AdminPartnerPatchInput,
  IMAGE_URL_INVALID_REASONS,
  PARTNER_CITY_MAX,
  PARTNER_CONTACT_MAX,
  PARTNER_DESCRIPTION_MAX,
  PARTNER_KINDS,
  PARTNER_NAME_MAX,
  PARTNER_NOTE_MAX,
  PARTNER_URL_MAX,
  type PartnerKind,
} from '@nri/shared';
import { debounceTime, firstValueFrom, map, type Observable } from 'rxjs';
import { toApiError } from '../../../../core/api/api-error';
import { AdminApi } from '../../../../core/moderation/admin.api';
import { SponsorLogo } from '../../../sponsors/sponsor-logo/sponsor-logo';

/** Дані діалогу: `partner` — редагування, немає — новий партнер (без співпраці). */
export interface PartnerDialogData {
  partner?: AdminPartnerDto;
}

type TextField =
  'owner' | 'name' | 'city' | 'description' | 'logoUrl' | 'websiteUrl' | 'contact' | 'note';
type Field = TextField | 'kind';
const FIELDS: readonly Field[] = [
  'owner',
  'name',
  'kind',
  'city',
  'description',
  'logoUrl',
  'websiteUrl',
  'contact',
  'note',
];

function trimmedRequired(control: AbstractControl<string>): ValidationErrors | null {
  return control.value.trim() ? null : { required: true };
}

function isHttpsUrl(value: string): boolean {
  try {
    return new URL(value).protocol === 'https:';
  } catch {
    return false;
  }
}

/** Порожньо чи коректне посилання https (як `z.url({ protocol: /^https$/ })`). */
function httpsUrl(control: AbstractControl<string>): ValidationErrors | null {
  const value = control.value.trim();
  return !value || isHttpsUrl(value) ? null : { https: true };
}

function previewUrl(value: string): string | null {
  const v = value.trim();
  return v && isHttpsUrl(v) ? v : null;
}

const text = (value: string, max: number, required = false) =>
  new FormControl(value, {
    nonNullable: true,
    validators: [...(required ? [trimmedRequired] : []), Validators.maxLength(max)],
  });

/**
 * Додавання й редагування партнера (адмін+, План 82): публічні поля (назва, вид, місто, опис,
 * логотип, сайт) і приватні (контакт, нотатка). PATCH — лише зі зміненими полями; без змін —
 * без запиту.
 */
@Component({
  selector: 'nri-admin-partner-dialog',
  imports: [
    ReactiveFormsModule,
    MatButtonModule,
    MatDialogModule,
    MatFormFieldModule,
    MatInputModule,
    MatSelectModule,
    MatCheckboxModule,
    TranslatePipe,
    SponsorLogo,
  ],
  templateUrl: './partner-dialog.html',
  styleUrl: './partner-dialog.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PartnerDialog {
  protected readonly data = inject<PartnerDialogData>(MAT_DIALOG_DATA);
  private readonly ref = inject<MatDialogRef<PartnerDialog, AdminPartnerDto>>(MatDialogRef);
  private readonly api = inject(AdminApi);

  protected readonly isNew = !this.data.partner;
  protected readonly kinds = PARTNER_KINDS;
  protected readonly max = {
    name: PARTNER_NAME_MAX,
    city: PARTNER_CITY_MAX,
    description: PARTNER_DESCRIPTION_MAX,
    url: PARTNER_URL_MAX,
    contact: PARTNER_CONTACT_MAX,
    note: PARTNER_NOTE_MAX,
  };

  private readonly p = this.data.partner;
  protected readonly form = new FormGroup({
    name: text(this.p?.name ?? '', PARTNER_NAME_MAX, true),
    kind: new FormControl<PartnerKind | null>(this.p?.kind ?? null, {
      validators: [Validators.required],
    }),
    city: text(this.p?.city ?? '', PARTNER_CITY_MAX),
    description: text(this.p?.description ?? '', PARTNER_DESCRIPTION_MAX),
    logoUrl: new FormControl(this.p?.logoUrl ?? '', {
      nonNullable: true,
      validators: [Validators.maxLength(PARTNER_URL_MAX), httpsUrl],
    }),
    websiteUrl: new FormControl(this.p?.websiteUrl ?? '', {
      nonNullable: true,
      validators: [Validators.maxLength(PARTNER_URL_MAX), httpsUrl],
    }),
    contact: text(this.p?.contact ?? '', PARTNER_CONTACT_MAX),
    note: text(this.p?.note ?? '', PARTNER_NOTE_MAX),
    owner: text(this.p?.owner?.nickname ?? this.p?.owner?.publicId ?? '', 64),
    verified: new FormControl(this.p?.verified ?? false, { nonNullable: true }),
  });
  protected readonly c = this.form.controls;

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
      this.setFieldErrors({ websiteUrl: 'admin.partners.errors.websiteUrl' });
    } else if (code === 'IMAGE_URL_INVALID') {
      const reason = (IMAGE_URL_INVALID_REASONS as readonly unknown[]).includes(d.reason)
        ? (d.reason as string)
        : 'unreachable';
      this.setFieldErrors({ logoUrl: `errors.imageUrl.${reason}` });
    } else if (code === 'RATE_LIMITED') {
      this.error.set(
        d.reason === 'busy' ? 'admin.partners.errors.busy' : 'admin.partners.errors.rateLimited',
      );
    } else if (code === 'VALIDATION' && d.field === 'owner') {
      this.setFieldErrors({ owner: 'admin.partners.errors.ownerNotFound' });
    } else if (code === 'VALIDATION' && Array.isArray(details)) {
      const fields: Partial<Record<Field, string>> = {};
      for (const issue of details as { path?: unknown[] }[]) {
        const field = issue.path?.[0];
        if (FIELDS.includes(field as Field)) {
          fields[field as Field] = 'admin.partners.errors.invalid';
        }
      }
      if (Object.keys(fields).length) this.setFieldErrors(fields);
      else this.error.set('errors.VALIDATION');
    } else if (code !== 'UNAUTHENTICATED') {
      this.error.set(`errors.${code}`);
    }
  }

  /** Запит створення чи PATCH лише зі зміненими полями; `null` — змін немає. */
  private request(): Observable<AdminPartnerDto> | null {
    const v = {
      name: this.c.name.value.trim(),
      kind: this.c.kind.value!,
      city: this.c.city.value.trim() || null,
      description: this.c.description.value.trim(),
      logoUrl: this.c.logoUrl.value.trim() || null,
      websiteUrl: this.c.websiteUrl.value.trim() || null,
      contact: this.c.contact.value.trim(),
      note: this.c.note.value.trim(),
    };
    const owner = this.c.owner.value.trim() || null;
    const current = this.p;
    // «Перевірений» (План 92) — лише в наявного партнера (після перевірки документів).
    if (!current) return this.api.createPartner({ ...v, owner });
    const patch: Record<string, unknown> = {};
    for (const key of Object.keys(v) as (keyof typeof v)[]) {
      if (v[key] !== current[key]) patch[key] = v[key];
    }
    if (this.c.verified.value !== (current.verified ?? false)) {
      patch['verified'] = this.c.verified.value;
    }
    // Власник (План 84): шлемо, лише якщо змінився (нікнейм чи публічний id).
    const was = current.owner;
    if (owner !== (was ? (was.nickname ?? was.publicId) : null) && owner !== was?.publicId) {
      patch['owner'] = owner;
    }
    return Object.keys(patch).length
      ? this.api.updatePartner(current.id, patch as AdminPartnerPatchInput)
      : null;
  }
}
