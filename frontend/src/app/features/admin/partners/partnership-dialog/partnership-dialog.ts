import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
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
import { MatSelectModule } from '@angular/material/select';
import { TranslatePipe } from '@ngx-translate/core';
import {
  type AdminPartnerDto,
  type AdminPartnershipDto,
  type AdminPartnershipPatchInput,
  PARTNERSHIP_STATUSES,
  PARTNERSHIP_TERMS_MAX,
  PARTNERSHIP_TYPES,
  type PartnershipStatus,
  type PartnershipType,
} from '@nri/shared';
import { firstValueFrom, type Observable } from 'rxjs';
import { toApiError } from '../../../../core/api/api-error';
import { AdminApi } from '../../../../core/moderation/admin.api';

/** Дані діалогу: партнер і `partnership` — редагування; без неї — нова співпраця. */
export interface PartnershipDialogData {
  partner: AdminPartnerDto;
  partnership?: AdminPartnershipDto;
  /** Сьогодні (`YYYY-MM-DD`, Київ) — початок нової співпраці за замовчуванням. */
  today: string;
}

/** Останній день не раніше за початок (порожній — безстроково). */
function endNotBeforeStart(group: AbstractControl): ValidationErrors | null {
  const start = group.get('startsOn')?.value as string;
  const end = group.get('endsOn')?.value as string;
  return start && end && end < start ? { endsBeforeStart: true } : null;
}

/**
 * Додавання й редагування співпраці (адмін+, План 82): тип (лише для нової), стан, дати й
 * умови. Відповідь сервера — увесь партнер зі свіжими позначками «показується зараз».
 */
@Component({
  selector: 'nri-admin-partnership-dialog',
  imports: [
    ReactiveFormsModule,
    MatButtonModule,
    MatDialogModule,
    MatFormFieldModule,
    MatInputModule,
    MatSelectModule,
    TranslatePipe,
  ],
  templateUrl: './partnership-dialog.html',
  styleUrl: './partnership-dialog.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PartnershipDialog {
  protected readonly data = inject<PartnershipDialogData>(MAT_DIALOG_DATA);
  private readonly ref = inject<MatDialogRef<PartnershipDialog, AdminPartnerDto>>(MatDialogRef);
  private readonly api = inject(AdminApi);

  protected readonly isNew = !this.data.partnership;
  protected readonly types = PARTNERSHIP_TYPES;
  protected readonly statuses = PARTNERSHIP_STATUSES;
  protected readonly termsMax = PARTNERSHIP_TERMS_MAX;

  private readonly s = this.data.partnership;
  protected readonly form = new FormGroup(
    {
      type: new FormControl<PartnershipType>(this.s?.type ?? PARTNERSHIP_TYPES[0], {
        nonNullable: true,
      }),
      status: new FormControl<PartnershipStatus>(this.s?.status ?? 'draft', { nonNullable: true }),
      startsOn: new FormControl(this.s?.startsOn ?? this.data.today, {
        nonNullable: true,
        validators: [Validators.required],
      }),
      endsOn: new FormControl(this.s?.endsOn ?? '', { nonNullable: true }),
      terms: new FormControl(this.s?.terms ?? '', {
        nonNullable: true,
        validators: [Validators.maxLength(PARTNERSHIP_TERMS_MAX)],
      }),
    },
    { validators: endNotBeforeStart },
  );
  protected readonly c = this.form.controls;

  protected readonly submitting = signal(false);
  protected readonly error = signal<string | null>(null);

  constructor() {
    if (!this.isNew) this.c.type.disable();
  }

  protected async submit(): Promise<void> {
    if (this.submitting()) return;
    this.error.set(null);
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
      const { code, details } = toApiError(err);
      if (code === 'UNAUTHENTICATED') return;
      const d = (details ?? {}) as { reason?: unknown };
      this.error.set(
        code === 'VALIDATION' && d.reason === 'before_start'
          ? 'admin.partners.errors.endsBeforeStart'
          : `errors.${code}`,
      );
      this.submitting.set(false);
    }
  }

  protected cancel(): void {
    this.ref.close();
  }

  private request(): Observable<AdminPartnerDto> | null {
    const v = {
      status: this.c.status.value,
      startsOn: this.c.startsOn.value,
      endsOn: this.c.endsOn.value || null,
      terms: this.c.terms.value.trim(),
    };
    const current = this.s;
    if (!current) {
      return this.api.createPartnership(this.data.partner.id, { type: this.c.type.value, ...v });
    }
    const patch: AdminPartnershipPatchInput = {};
    if (v.status !== current.status) patch.status = v.status;
    if (v.startsOn !== current.startsOn) patch.startsOn = v.startsOn;
    if (v.endsOn !== current.endsOn) patch.endsOn = v.endsOn;
    if (v.terms !== current.terms) patch.terms = v.terms;
    return Object.keys(patch).length ? this.api.updatePartnership(current.id, patch) : null;
  }
}
