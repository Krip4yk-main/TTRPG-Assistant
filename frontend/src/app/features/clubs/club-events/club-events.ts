import { HttpClient } from '@angular/common/http';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { RouterLink } from '@angular/router';
import { TranslatePipe } from '@ngx-translate/core';
import {
  localDate,
  type ClubEventAttendanceDto,
  type ClubEventCreateInput,
  type ClubEventDto,
  type ClubEventRepeat,
} from '@nri/shared';
import { firstValueFrom, type Observable } from 'rxjs';
import { toApiError } from '../../../core/api/api-error';
import { CatalogStore } from '../../../core/catalog/catalog.store';
import { eventDateLabel, eventTimeRange } from '../../events/event-date';

interface EventForm {
  title: string;
  description: string;
  place: string;
  startTime: string;
  durationMinutes: number;
  repeat: ClubEventRepeat;
  weekdays: number[];
  intervalWeeks: number;
  startsOn: string;
  endsOn: string;
}

interface TableForm {
  gm: string;
  title: string;
  systemId: number | null;
  seats: number;
  note: string;
}

const emptyEvent = (): EventForm => ({
  title: '',
  description: '',
  place: '',
  startTime: '18:00',
  durationMinutes: 240,
  repeat: 'weekly',
  weekdays: [5],
  intervalWeeks: 1,
  startsOn: localDate(new Date(), 'Europe/Kyiv'),
  endsOn: '',
});

const emptyTable = (): TableForm => ({ gm: '', title: '', systemId: null, seats: 4, note: '' });

/**
 * Ігротеки клубу для власника (`/my-clubs/:id/events`, План 85): створити ігротеку (разову чи
 * з повторенням, як налаштує власник), змінити, скасувати окремий день, додати столи з
 * майстрами клубу, подивитися записи на дату й позначити «прийшли».
 */
@Component({
  selector: 'nri-club-events',
  imports: [
    FormsModule,
    MatButtonModule,
    MatCheckboxModule,
    MatFormFieldModule,
    MatInputModule,
    MatSelectModule,
    RouterLink,
    TranslatePipe,
  ],
  templateUrl: './club-events.html',
  styleUrl: './club-events.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ClubEvents {
  private readonly http = inject(HttpClient);
  private readonly catalog = inject(CatalogStore);

  readonly id = input.required<string>();

  protected readonly events = signal<ClubEventDto[] | null>(null);
  protected readonly live = signal(true);
  protected readonly notFound = signal(false);
  protected readonly busy = signal(false);
  protected readonly message = signal<{ kind: 'info' | 'error'; key: string } | null>(null);
  /** Відкрита форма: `null` — закрита; `0` — нова ігротека; інакше — id ігротеки. */
  protected readonly editing = signal<number | null>(null);
  protected form: EventForm = emptyEvent();
  /** Форма нового столу — для якої ігротеки відкрита. */
  protected readonly tableFor = signal<number | null>(null);
  protected table: TableForm = emptyTable();
  protected readonly attendance = signal<{ eventId: number; dto: ClubEventAttendanceDto } | null>(
    null,
  );
  protected readonly weekdays = [0, 1, 2, 3, 4, 5, 6];
  protected readonly dateLabel = eventDateLabel;
  protected readonly timeRange = eventTimeRange;
  protected readonly systems = computed(() => this.catalog.catalog()?.systems ?? []);

  constructor() {
    void this.catalog.load();
    effect(() => void this.load(this.id()));
  }

  private base(): string {
    return `/api/clubs/${this.id()}/events`;
  }

  private async load(id: string): Promise<void> {
    try {
      const dto = await firstValueFrom(
        this.http.get<{ items: ClubEventDto[]; live: boolean }>(`/api/clubs/${id}/events`),
      );
      this.events.set(dto.items);
      this.live.set(dto.live);
    } catch (err) {
      if (toApiError(err).code === 'NOT_FOUND') this.notFound.set(true);
    }
  }

  protected startCreate(): void {
    this.form = emptyEvent();
    this.editing.set(0);
  }

  protected startEdit(e: ClubEventDto): void {
    this.form = {
      title: e.title,
      description: e.description,
      place: e.place,
      startTime: e.startTime,
      durationMinutes: e.durationMinutes,
      repeat: e.repeat,
      weekdays: [...e.weekdays],
      intervalWeeks: e.intervalWeeks,
      startsOn: e.startsOn,
      endsOn: e.endsOn ?? '',
    };
    this.editing.set(e.id);
  }

  protected toggleWeekday(d: number, on: boolean): void {
    const set = new Set(this.form.weekdays);
    if (on) set.add(d);
    else set.delete(d);
    this.form.weekdays = [...set].sort();
  }

  protected saveEvent(): Promise<void> {
    const f = this.form;
    const body: ClubEventCreateInput = {
      title: f.title.trim(),
      description: f.description.trim(),
      place: f.place.trim(),
      startTime: f.startTime,
      durationMinutes: Number(f.durationMinutes),
      repeat: f.repeat,
      weekdays: f.repeat === 'weekly' ? f.weekdays : [],
      intervalWeeks: Number(f.intervalWeeks),
      startsOn: f.startsOn,
      endsOn: f.repeat === 'weekly' && f.endsOn ? f.endsOn : null,
    };
    const id = this.editing();
    const request =
      id === 0
        ? this.http.post<{ items: ClubEventDto[]; live: boolean }>(this.base(), body)
        : this.http.patch<{ items: ClubEventDto[]; live: boolean }>(`/api/club-events/${id}`, body);
    return this.run(request, 'saved', () => this.editing.set(null));
  }

  protected deleteEvent(e: ClubEventDto): Promise<void> {
    return this.run(
      this.http.delete<{ items: ClubEventDto[]; live: boolean }>(`/api/club-events/${e.id}`),
      'deleted',
    );
  }

  protected skipDay(e: ClubEventDto, date: string): Promise<void> {
    return this.run(
      this.http.patch<{ items: ClubEventDto[]; live: boolean }>(`/api/club-events/${e.id}`, {
        skip: date,
      }),
      'skipped',
    );
  }

  protected unskipDay(e: ClubEventDto, date: string): Promise<void> {
    return this.run(
      this.http.patch<{ items: ClubEventDto[]; live: boolean }>(`/api/club-events/${e.id}`, {
        unskip: date,
      }),
      'unskipped',
    );
  }

  protected startTable(e: ClubEventDto): void {
    this.table = emptyTable();
    this.tableFor.set(e.id);
  }

  protected saveTable(): Promise<void> {
    const eventId = this.tableFor();
    if (eventId === null) return Promise.resolve();
    const t = this.table;
    return this.run(
      this.http.post<{ items: ClubEventDto[]; live: boolean }>(
        `/api/club-events/${eventId}/tables`,
        {
          gm: t.gm.trim(),
          title: t.title.trim(),
          systemId: t.systemId,
          seats: Number(t.seats),
          note: t.note.trim(),
        },
      ),
      'tableAdded',
      () => this.tableFor.set(null),
    );
  }

  protected deleteTable(tableId: number): Promise<void> {
    return this.run(
      this.http.delete<{ items: ClubEventDto[]; live: boolean }>(
        `/api/club-event-tables/${tableId}`,
      ),
      'tableDeleted',
    );
  }

  protected async showAttendance(e: ClubEventDto, date: string): Promise<void> {
    try {
      const dto = await firstValueFrom(
        this.http.get<ClubEventAttendanceDto>(`/api/club-events/${e.id}/days/${date}`),
      );
      this.attendance.set({ eventId: e.id, dto });
    } catch (err) {
      this.message.set({ kind: 'error', key: `errors.${toApiError(err).code}` });
    }
  }

  protected async setCame(publicId: string, came: boolean): Promise<void> {
    const a = this.attendance();
    if (!a) return;
    try {
      const dto = await firstValueFrom(
        this.http.put<ClubEventAttendanceDto>(
          `/api/club-events/${a.eventId}/days/${a.dto.date}/came`,
          { publicId, came },
        ),
      );
      this.attendance.set({ eventId: a.eventId, dto });
    } catch (err) {
      this.message.set({ kind: 'error', key: `errors.${toApiError(err).code}` });
    }
  }

  private async run(
    request: Observable<{ items: ClubEventDto[]; live: boolean }>,
    done: string,
    after?: () => void,
  ): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.message.set(null);
    try {
      const dto = await firstValueFrom(request);
      this.events.set(dto.items);
      this.live.set(dto.live);
      after?.();
      this.message.set({ kind: 'info', key: `clubEvents.done.${done}` });
    } catch (err) {
      const { code, details } = toApiError(err);
      if (code === 'UNAUTHENTICATED') return;
      const d = (details ?? {}) as { field?: unknown; reason?: unknown };
      this.message.set({
        kind: 'error',
        key:
          d.field === 'gm'
            ? 'clubEvents.errors.gm'
            : code === 'VALIDATION'
              ? 'clubEvents.errors.invalid'
              : `errors.${code}`,
      });
    } finally {
      this.busy.set(false);
    }
  }
}
