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
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { TranslatePipe } from '@ngx-translate/core';
import {
  type AdminPartnerDto,
  type AdminPartnerItemDto,
  type AdminPartnerItemCreateInput,
  type AdminPartnerItemPatchInput,
  PARTNER_ITEM_KINDS,
  PARTNER_ITEM_NAME_MAX,
  PARTNER_ITEM_SYSTEMS_MAX,
  PARTNER_URL_MAX,
  type PartnerItemKind,
} from '@nri/shared';
import { firstValueFrom, type Observable } from 'rxjs';
import { toApiError } from '../../../../core/api/api-error';
import { AdminApi } from '../../../../core/moderation/admin.api';

/** Дані діалогу: партнер і `item` — редагування; без нього — новий товар. */
export interface ItemDialogData {
  partner: Pick<AdminPartnerDto, 'id' | 'name'>;
  item?: AdminPartnerItemDto;
  /**
   * Інші запити (кабінет партнера, План 92): системи з публічного каталогу, збереження — у
   * кабінет. Немає — адмінка. Діалог закривається тим, що повернув запит.
   */
  source?: {
    systems(): Observable<{ id: number; name: string }[]>;
    create(partnerId: number, input: AdminPartnerItemCreateInput): Observable<unknown>;
    update(itemId: number, patch: AdminPartnerItemPatchInput): Observable<unknown>;
  };
}

function httpsUrl(control: AbstractControl<string>): ValidationErrors | null {
  const value = control.value.trim();
  if (!value) return null;
  try {
    return new URL(value).protocol === 'https:' ? null : { https: true };
  } catch {
    return { https: true };
  }
}

function trimmedRequired(control: AbstractControl<string>): ValidationErrors | null {
  return control.value.trim() ? null : { required: true };
}

const sameIds = (a: number[], b: number[]) =>
  a.length === b.length && [...a].sort().every((v, i) => v === [...b].sort()[i]);

/**
 * Товар крамниці (адмін+, План 83): назва, вид, посилання https, системи каталогу, «є в
 * наявності». Відповідь сервера — увесь партнер.
 */
@Component({
  selector: 'nri-admin-partner-item-dialog',
  imports: [
    ReactiveFormsModule,
    MatButtonModule,
    MatCheckboxModule,
    MatDialogModule,
    MatFormFieldModule,
    MatInputModule,
    MatSelectModule,
    TranslatePipe,
  ],
  templateUrl: './item-dialog.html',
  styleUrl: './item-dialog.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ItemDialog {
  protected readonly data = inject<ItemDialogData>(MAT_DIALOG_DATA);
  private readonly ref = inject<MatDialogRef<ItemDialog, unknown>>(MatDialogRef);
  private readonly api = inject(AdminApi);

  protected readonly isNew = !this.data.item;
  protected readonly kinds = PARTNER_ITEM_KINDS;
  protected readonly nameMax = PARTNER_ITEM_NAME_MAX;
  protected readonly urlMax = PARTNER_URL_MAX;
  protected readonly systemsMax = PARTNER_ITEM_SYSTEMS_MAX;
  protected readonly systems = signal<{ id: number; name: string }[] | null>(null);

  private readonly i = this.data.item;
  protected readonly form = new FormGroup({
    name: new FormControl(this.i?.name ?? '', {
      nonNullable: true,
      validators: [trimmedRequired, Validators.maxLength(PARTNER_ITEM_NAME_MAX)],
    }),
    kind: new FormControl<PartnerItemKind | null>(this.i?.kind ?? null, {
      validators: [Validators.required],
    }),
    url: new FormControl(this.i?.url ?? '', {
      nonNullable: true,
      validators: [trimmedRequired, Validators.maxLength(PARTNER_URL_MAX), httpsUrl],
    }),
    systemIds: new FormControl<number[]>(this.i?.systemIds ?? [], {
      nonNullable: true,
      validators: [
        Validators.required,
        (c: AbstractControl<number[]>) =>
          c.value.length > PARTNER_ITEM_SYSTEMS_MAX ? { tooMany: true } : null,
      ],
    }),
    inStock: new FormControl(this.i?.inStock ?? true, { nonNullable: true }),
  });
  protected readonly c = this.form.controls;

  protected readonly submitting = signal(false);
  protected readonly error = signal<string | null>(null);

  constructor() {
    void this.loadSystems();
  }

  private async loadSystems(): Promise<void> {
    try {
      const src = this.data.source;
      this.systems.set(
        src
          ? await firstValueFrom(src.systems())
          : (await firstValueFrom(this.api.catalogSystems())).items,
      );
    } catch {
      this.error.set('admin.partners.items.systemsError');
    }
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
      const d = (details ?? {}) as { field?: unknown };
      this.error.set(
        code === 'IMAGE_URL_INVALID' && d.field === 'websiteUrl'
          ? 'admin.partners.errors.websiteUrl'
          : `errors.${code}`,
      );
      this.submitting.set(false);
    }
  }

  protected cancel(): void {
    this.ref.close();
  }

  private request(): Observable<unknown> | null {
    const v = {
      name: this.c.name.value.trim(),
      kind: this.c.kind.value!,
      url: this.c.url.value.trim(),
      systemIds: this.c.systemIds.value,
      inStock: this.c.inStock.value,
    };
    const current = this.i;
    const src = this.data.source;
    if (!current)
      return src
        ? src.create(this.data.partner.id, v)
        : this.api.createPartnerItem(this.data.partner.id, v);
    const patch: AdminPartnerItemPatchInput = {};
    if (v.name !== current.name) patch.name = v.name;
    if (v.kind !== current.kind) patch.kind = v.kind;
    if (v.url !== current.url) patch.url = v.url;
    if (v.inStock !== current.inStock) patch.inStock = v.inStock;
    if (!sameIds(v.systemIds, current.systemIds)) patch.systemIds = v.systemIds;
    if (!Object.keys(patch).length) return null;
    return src ? src.update(current.id, patch) : this.api.updatePartnerItem(current.id, patch);
  }
}
