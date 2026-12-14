import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormArray, FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MatDatepickerModule } from '@angular/material/datepicker';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { TranslatePipe } from '@ngx-translate/core';
import {
  localDate,
  PAST_SESSION_MIN_DATE,
  SESSION_SUMMARY_MAX,
  type SessionDto,
  type SessionPeopleDto,
} from '@nri/shared';
import { firstValueFrom } from 'rxjs';
import { toApiError } from '../../../core/api/api-error';
import {
  differentZones,
  formatDateTime,
  fromIsoDate,
  provideUkDates,
  utcToZonedInput,
  zonedInputToUtc,
} from '../../../core/i18n/dates';
import { formatHours } from '../../../core/i18n/duration';
import { SessionsApi } from '../../../core/sessions/sessions.api';
import { SESSION_DURATIONS } from '../session-durations';

export interface SessionRecordDialogData {
  gameId: number;
  /** Проведена сесія, яку виправляють; `null` — додати минулу, зіграну поза сайтом. */
  session: SessionDto | null;
  /** Пояс гри: у ньому вводяться дата й час. */
  timezone: string;
  /** Пояс глядача — для підказки, якщо відрізняється. */
  viewerTimezone: string;
  /** Тривалість гри — для нової минулої сесії. */
  durationMinutes?: number;
  /** Перед запитом: власна зміна не має піднімати банер «Є оновлення». */
  beforeRequest?: () => void;
}

/** «Не відбулася» чи «Прибрати» — підтвердження й запит веде список сесій. */
export const RECORD_NOT_HELD = 'not-held' as const;
export type SessionRecordResult = SessionDto | typeof RECORD_NOT_HELD;

const DEFAULT_DURATION = 240;

/**
 * Історія сесій без жорстких прив'язок (План 81): виправити проведену сесію (коли була, скільки
 * тривала, хто був) або додати минулу, зіграну поза сайтом. Відмітити можна і тих, хто вже не в грі.
 * Підсумок наявної сесії — окремою дією в списку. Закривається з оновленою `SessionDto`.
 */
@Component({
  selector: 'nri-session-record-dialog',
  imports: [
    ReactiveFormsModule,
    MatButtonModule,
    MatCheckboxModule,
    MatDatepickerModule,
    MatDialogModule,
    MatFormFieldModule,
    MatInputModule,
    MatSelectModule,
    TranslatePipe,
  ],
  providers: [provideUkDates()],
  templateUrl: './session-record-dialog.html',
  styleUrl: './session-record-dialog.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SessionRecordDialog {
  protected readonly data = inject<SessionRecordDialogData>(MAT_DIALOG_DATA);
  private readonly ref =
    inject<MatDialogRef<SessionRecordDialog, SessionRecordResult>>(MatDialogRef);
  private readonly api = inject(SessionsApi);

  protected readonly session = this.data.session;
  protected readonly max = SESSION_SUMMARY_MAX;
  protected readonly minDate = fromIsoDate(PAST_SESSION_MIN_DATE);
  protected readonly maxDate = fromIsoDate(localDate(new Date(), this.data.timezone));
  private readonly initial = this.session
    ? utcToZonedInput(this.session.startsAt, this.data.timezone)
    : { date: null, time: '' };
  private readonly duration =
    this.session?.durationMinutes ?? this.data.durationMinutes ?? DEFAULT_DURATION;
  /** Тривалість сесії могла бути й не зі списку (стара гра) — тоді вона теж є серед варіантів. */
  protected readonly durations = [...new Set([...SESSION_DURATIONS, this.duration])].sort(
    (a, b) => a - b,
  );

  protected readonly form = new FormGroup({
    date: new FormControl<Date | null>(this.initial.date, { validators: [Validators.required] }),
    time: new FormControl(this.initial.time, {
      nonNullable: true,
      validators: [Validators.required],
    }),
    durationMinutes: new FormControl(this.duration, { nonNullable: true }),
    present: new FormArray<FormControl<boolean>>([]),
    summary: new FormControl('', {
      nonNullable: true,
      validators: [Validators.maxLength(SESSION_SUMMARY_MAX)],
    }),
  });
  protected readonly people = signal<SessionPeopleDto['people'] | null>(null);
  protected readonly loadFailed = signal(false);
  protected readonly submitting = signal(false);
  protected readonly error = signal<string | null>(null);
  /** Час ще не настав: помилка біля дати. */
  protected readonly future = signal(false);
  protected readonly title = computed(() =>
    this.session ? 'sessions.record.titleEdit' : 'sessions.record.titleAdd',
  );

  /** Обраний момент у поясі глядача (коли пояси різні) — у списку сесій саме він. */
  protected readonly preview = signal<string | null>(null);

  constructor() {
    if (differentZones(this.data.timezone, this.data.viewerTimezone)) {
      const update = () => {
        const { date, time } = this.form.getRawValue();
        const iso = zonedInputToUtc(date, time, this.data.timezone);
        this.preview.set(
          iso ? formatDateTime(iso, this.data.viewerTimezone, { showZone: true }) : null,
        );
      };
      update();
      this.form.valueChanges.pipe(takeUntilDestroyed()).subscribe(update);
    }
    void this.load();
  }

  protected hours(minutes: number): string {
    return formatHours(minutes);
  }

  protected async load(): Promise<void> {
    this.loadFailed.set(false);
    try {
      const { people } = await firstValueFrom(
        this.api.people(this.data.gameId, this.session?.id ?? null),
      );
      const present = this.form.controls.present;
      present.clear();
      for (const p of people) present.push(new FormControl(p.present, { nonNullable: true }));
      this.people.set(people);
    } catch (err) {
      if (toApiError(err).code !== 'UNAUTHENTICATED') this.loadFailed.set(true);
    }
  }

  protected async submit(): Promise<void> {
    const people = this.people();
    if (this.submitting() || !people) return;
    this.error.set(null);
    this.future.set(false);
    const v = this.form.getRawValue();
    const startsAt = zonedInputToUtc(v.date, v.time, this.data.timezone);
    if (this.form.invalid || !startsAt) {
      this.form.markAllAsTouched();
      return;
    }
    if (Date.parse(startsAt) > Date.now()) {
      this.future.set(true);
      return;
    }
    const record = {
      startsAt,
      durationMinutes: v.durationMinutes,
      attendance: people.map((p, i) => ({ publicId: p.publicId, present: v.present[i]! })),
    };
    this.submitting.set(true);
    this.data.beforeRequest?.();
    try {
      const request = this.session
        ? this.api.record(this.session.id, record)
        : this.api.addPast(this.data.gameId, { ...record, summary: v.summary.trim() || null });
      this.ref.close(await firstValueFrom(request));
    } catch (err) {
      const { code } = toApiError(err);
      if (code === 'SESSION_NOT_PAST') this.future.set(true);
      else if (code !== 'UNAUTHENTICATED') this.error.set(`errors.${code}`);
      // Склад міг змінитися — оновлюємо список.
      if (code === 'VALIDATION') void this.load();
      this.submitting.set(false);
    }
  }

  protected notHeld(): void {
    this.ref.close(RECORD_NOT_HELD);
  }

  protected cancel(): void {
    this.ref.close();
  }
}
