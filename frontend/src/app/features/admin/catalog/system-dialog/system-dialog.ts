import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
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
  type AdminCatalogSystemDto,
  type AdminCatalogSystemPatchInput,
  CATALOG_NAME_MAX,
  CATALOG_PUBLISHER_MAX,
  CATALOG_URL_MAX,
  CATALOG_SLUG_MAX,
  CATALOG_SLUG_RE,
  type CatalogGenreDto,
  DICE_RULE_PRESETS,
  type DiceRange,
  type DiceRulePresetId,
  type DiceRulesMode,
  DICE_RULES_MODES,
  diceRulePresetOf,
  type SystemDiceRules,
  systemDiceRulesSchema,
} from '@nri/shared';
import { firstValueFrom, type Observable, pairwise, startWith } from 'rxjs';
import { toApiError } from '../../../../core/api/api-error';
import { AdminApi } from '../../../../core/moderation/admin.api';
import { SelectSearch } from '../../../../shared/forms/select-search/select-search';

/** Дані діалогу: `system` — редагування (slug незмінний), немає — нова система. */
export interface SystemDialogData {
  system?: AdminCatalogSystemDto;
  genres: readonly CatalogGenreDto[];
  /** Порядок нової системи за замовчуванням (у кінець списку). */
  nextSort: number;
}

/** Межі порядку — як у `adminCatalogSystemCreateSchema`. */
const SORT_LIMIT = 1_000_000;

/** Порожньо або https-адреса (як на сервері). */
function httpsUrl(control: AbstractControl<string>): ValidationErrors | null {
  const v = control.value.trim();
  if (!v) return null;
  try {
    const u = new URL(v);
    return u.protocol === 'https:' && u.hostname ? null : { https: true };
  } catch {
    return { https: true };
  }
}

function trimmedRequired(control: AbstractControl<string>): ValidationErrors | null {
  return control.value.trim() ? null : { required: true };
}

/** Вибір у списку: «невідомо», готове правило або «свої правила» (поля нижче). */
type DiceChoice = 'unknown' | DiceRulePresetId | 'custom';

const num = (v: number | string | null | undefined): number | null =>
  v === null || v === undefined || v === '' ? null : Number(v);
const pair = (a: number | null, b: number | null): DiceRange | null =>
  a === null && b === null ? null : [a ?? b!, b ?? a!];

/**
 * Додавання й редагування системи каталогу (адмін+): назва, код (лише при створенні), жанр
 * за замовчуванням, порядок, крити й провали (План 55). Закривається з відповіддю сервера; без змін — без запиту.
 */
@Component({
  selector: 'nri-admin-system-dialog',
  imports: [
    SelectSearch,
    ReactiveFormsModule,
    MatButtonModule,
    MatCheckboxModule,
    MatDialogModule,
    MatFormFieldModule,
    MatInputModule,
    MatSelectModule,
    TranslatePipe,
  ],
  templateUrl: './system-dialog.html',
  styleUrl: './system-dialog.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SystemDialog {
  protected readonly data = inject<SystemDialogData>(MAT_DIALOG_DATA);
  private readonly ref = inject<MatDialogRef<SystemDialog, AdminCatalogSystemDto>>(MatDialogRef);
  private readonly api = inject(AdminApi);

  protected readonly isNew = !this.data.system;
  protected readonly nameMax = CATALOG_NAME_MAX;
  protected readonly slugMax = CATALOG_SLUG_MAX;
  protected readonly publisherMax = CATALOG_PUBLISHER_MAX;

  protected readonly form = new FormGroup({
    name: new FormControl(this.data.system?.name ?? '', {
      nonNullable: true,
      validators: [trimmedRequired, Validators.maxLength(CATALOG_NAME_MAX)],
    }),
    slug: new FormControl(this.data.system?.slug ?? '', {
      nonNullable: true,
      validators: this.isNew
        ? [
            trimmedRequired,
            Validators.maxLength(CATALOG_SLUG_MAX),
            Validators.pattern(CATALOG_SLUG_RE),
          ]
        : [],
    }),
    genreId: new FormControl<number | null>(this.data.system?.defaultGenreId ?? null, [
      Validators.required,
    ]),
    publisher: new FormControl(this.data.system?.publisher ?? '', {
      nonNullable: true,
      validators: [Validators.maxLength(CATALOG_PUBLISHER_MAX)],
    }),
    publisherUrl: new FormControl(this.data.system?.publisherUrl ?? '', {
      nonNullable: true,
      validators: [Validators.maxLength(CATALOG_URL_MAX), httpsUrl],
    }),
    isFan: new FormControl(this.data.system?.isFan ?? false, { nonNullable: true }),
    sort: new FormControl<number | null>(this.data.system?.sort ?? this.data.nextSort, [
      Validators.required,
      Validators.pattern(/^-?\d+$/),
      Validators.min(-SORT_LIMIT),
      Validators.max(SORT_LIMIT),
    ]),
  });
  protected readonly c = this.form.controls;

  /**
   * Крити й провали; «невідомо» — `null` на сервері. Основне — готове правило зі списку; «свої
   * правила» відкривають поля, де адмін сам описує, як читати кидок.
   */
  private readonly rules = this.data.system?.diceRules ?? null;
  protected readonly dice = new FormGroup({
    choice: new FormControl<DiceChoice>(
      this.rules ? (diceRulePresetOf(this.rules) ?? 'custom') : 'unknown',
      { nonNullable: true },
    ),
    mode: new FormControl<DiceRulesMode>(this.rules?.mode ?? 'single', { nonNullable: true }),
    sides: new FormControl<number | null>(this.rules?.sides ?? 20),
    count: new FormControl<number | null>(
      this.rules?.mode === 'sum' || this.rules?.mode === 'match' ? this.rules.count : 2,
    ),
    critFrom: new FormControl<number | null>(this.range('crit')?.[0] ?? null),
    critTo: new FormControl<number | null>(this.range('crit')?.[1] ?? null),
    failFrom: new FormControl<number | null>(this.range('fail')?.[0] ?? null),
    failTo: new FormControl<number | null>(this.range('fail')?.[1] ?? null),
    critMax: new FormControl<number | null>(this.rules?.mode === 'pool' ? this.rules.critMax : 2),
    failHalfOnes: new FormControl(this.rules?.mode === 'pool' ? this.rules.failHalfOnes : false, {
      nonNullable: true,
    }),
  });
  protected readonly d = this.dice.controls;
  protected readonly diceChoices: readonly DiceChoice[] = [
    'unknown',
    ...DICE_RULE_PRESETS.map((p) => p.id),
    'custom',
  ];
  protected readonly diceModes = DICE_RULES_MODES;

  constructor() {
    // З готового правила у «свої правила» — поля стартують із нього, щоб лише підправити.
    this.d.choice.valueChanges
      .pipe(startWith(this.d.choice.value), pairwise(), takeUntilDestroyed())
      .subscribe(([prev, next]) => {
        const preset = DICE_RULE_PRESETS.find((p) => p.id === prev);
        if (next === 'custom' && preset) this.fill(preset.rules);
      });
  }

  /** Поля «своїх правил» з готових правил. */
  private fill(r: SystemDiceRules): void {
    const single = r.mode === 'single' || r.mode === 'sum';
    this.dice.patchValue({
      mode: r.mode,
      sides: r.sides,
      ...(r.mode === 'sum' || r.mode === 'match' ? { count: r.count } : {}),
      critFrom: single ? (r.crit?.[0] ?? null) : null,
      critTo: single ? (r.crit?.[1] ?? null) : null,
      failFrom: single ? (r.fail?.[0] ?? null) : null,
      failTo: single ? (r.fail?.[1] ?? null) : null,
      ...(r.mode === 'pool' ? { critMax: r.critMax, failHalfOnes: r.failHalfOnes } : {}),
    });
  }

  protected readonly submitting = signal(false);
  protected readonly error = signal<string | null>(null);

  protected async submit(): Promise<void> {
    if (this.submitting()) return;
    this.error.set(null);
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }
    if (this.diceRules() === undefined) {
      this.error.set('admin.catalog.dice.invalid');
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
      const reason = (details as { reason?: unknown } | undefined)?.reason;
      if (code === 'CATALOG_SLUG_TAKEN') {
        this.c.slug.setErrors({ taken: true });
      } else if (code === 'VALIDATION' && reason === 'UNKNOWN_GENRE') {
        this.c.genreId.setErrors({ unknown: true });
      } else if (code !== 'UNAUTHENTICATED') {
        this.error.set(`errors.${code}`);
      }
      this.submitting.set(false);
    }
  }

  protected cancel(): void {
    this.ref.close();
  }

  private range(kind: 'crit' | 'fail'): DiceRange | null {
    const r = this.data.system?.diceRules ?? null;
    return r && (r.mode === 'single' || r.mode === 'sum') ? r[kind] : null;
  }

  /** Правила з форми: `null` — невідомо, `undefined` — заповнено неправильно. */
  protected diceRules(): SystemDiceRules | null | undefined {
    const v = this.dice.getRawValue();
    if (v.choice === 'unknown') return null;
    if (v.choice !== 'custom') {
      // Те саме готове правило — збережені правила як є (без зайвого PATCH через порядок полів).
      if (this.rules && diceRulePresetOf(this.rules) === v.choice) return this.rules;
      return DICE_RULE_PRESETS.find((p) => p.id === v.choice)!.rules;
    }
    const sides = num(v.sides) ?? 0;
    const raw =
      v.mode === 'pool'
        ? { mode: 'pool', sides, critMax: num(v.critMax), failHalfOnes: v.failHalfOnes }
        : v.mode === 'match'
          ? { mode: 'match', sides, count: num(v.count) ?? 0 }
          : {
              mode: v.mode,
              sides,
              ...(v.mode === 'sum' ? { count: num(v.count) ?? 0 } : {}),
              crit: pair(num(v.critFrom), num(v.critTo)),
              fail: pair(num(v.failFrom), num(v.failTo)),
            };
    const parsed = systemDiceRulesSchema.safeParse(raw);
    return parsed.success ? (parsed.data as SystemDiceRules) : undefined;
  }

  /** Запит створення чи PATCH лише зі зміненими полями; `null` — змін немає. */
  private request(): Observable<AdminCatalogSystemDto> | null {
    const name = this.c.name.value.trim();
    const defaultGenreId = this.c.genreId.value!;
    const sort = Number(this.c.sort.value);
    const publisher = this.c.publisher.value.trim() || null;
    const publisherUrl = this.c.publisherUrl.value.trim() || null;
    const isFan = this.c.isFan.value;
    const current = this.data.system;
    if (!current) {
      return this.api.createCatalogSystem({
        name,
        slug: this.c.slug.value.trim(),
        defaultGenreId,
        sort,
        diceRules: this.diceRules() ?? null,
        publisher,
        publisherUrl,
        isFan,
      });
    }
    const patch: AdminCatalogSystemPatchInput = {};
    if (name !== current.name) patch.name = name;
    if (defaultGenreId !== current.defaultGenreId) patch.defaultGenreId = defaultGenreId;
    if (sort !== current.sort) patch.sort = sort;
    if (publisher !== (current.publisher ?? null)) patch.publisher = publisher;
    if (publisherUrl !== (current.publisherUrl ?? null)) patch.publisherUrl = publisherUrl;
    if (isFan !== (current.isFan ?? false)) patch.isFan = isFan;
    const diceRules = this.diceRules() ?? null;
    if (JSON.stringify(diceRules) !== JSON.stringify(current.diceRules ?? null)) {
      patch.diceRules = diceRules;
    }
    return Object.keys(patch).length ? this.api.updateCatalogSystem(current.id, patch) : null;
  }
}
