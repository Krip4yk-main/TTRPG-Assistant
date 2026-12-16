import { HttpClient } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, effect, inject, input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { RouterLink } from '@angular/router';
import { TranslatePipe } from '@ngx-translate/core';
import type { OwnedVenueDto, QuietWindowInput, VenueInput } from '@nri/shared';
import { firstValueFrom, type Observable } from 'rxjs';
import { toApiError } from '../../../core/api/api-error';

/**
 * Заклад для власника (`/my-clubs/:id/venue`, План 86): дані закладу (адреса, години, умови,
 * столи), «Дані актуальні», запити столів від майстрів — підтвердити чи відхилити з причиною.
 */
@Component({
  selector: 'nri-club-venue',
  imports: [
    FormsModule,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
    MatSelectModule,
    RouterLink,
    TranslatePipe,
  ],
  templateUrl: './club-venue.html',
  styleUrl: './club-venue.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ClubVenue {
  private readonly http = inject(HttpClient);

  readonly id = input.required<string>();

  protected readonly data = signal<OwnedVenueDto | null>(null);
  protected readonly notFound = signal(false);
  protected readonly busy = signal(false);
  protected readonly message = signal<{ kind: 'info' | 'error'; key: string } | null>(null);
  protected form: Required<VenueInput> = { address: '', hours: '', conditions: '', tablesCount: 0 };
  protected readonly weekdays = [0, 1, 2, 3, 4, 5, 6];
  /** Нове вікно тихих годин (План 87). */
  protected quiet: { weekday: number; start: string; end: string; offer: string; until: string } = {
    weekday: 0,
    start: '12:00',
    end: '16:00',
    offer: '',
    until: '',
  };
  /** Причина відхилення — окремо для кожної гри. */
  protected readonly answers: Record<number, string> = {};

  constructor() {
    effect(() => void this.load(this.id()));
  }

  private base(): string {
    return `/api/clubs/${this.id()}/venue`;
  }

  private async load(id: string): Promise<void> {
    try {
      this.apply(await firstValueFrom(this.http.get<OwnedVenueDto>(`/api/clubs/${id}/venue`)));
    } catch (err) {
      if (toApiError(err).code === 'NOT_FOUND') this.notFound.set(true);
    }
  }

  private apply(dto: OwnedVenueDto): void {
    this.data.set(dto);
    const v = dto.venue;
    if (v) {
      this.form = {
        address: v.address,
        hours: v.hours,
        conditions: v.conditions,
        tablesCount: v.tablesCount,
      };
    }
  }

  protected save(): Promise<void> {
    return this.run(
      this.http.put<OwnedVenueDto>(this.base(), {
        address: this.form.address.trim(),
        hours: this.form.hours.trim(),
        conditions: this.form.conditions.trim(),
        tablesCount: Number(this.form.tablesCount) || 0,
      }),
      'saved',
    );
  }

  protected fresh(): Promise<void> {
    return this.run(this.http.post<OwnedVenueDto>(`${this.base()}/fresh`, {}), 'fresh');
  }

  protected addQuiet(): Promise<void> {
    const q = this.quiet;
    const body: QuietWindowInput = {
      weekday: Number(q.weekday),
      start: q.start,
      end: q.end,
      offer: q.offer.trim(),
      until: q.until || null,
    };
    return this.run(this.http.post<OwnedVenueDto>(`${this.base()}/quiet`, body), 'quietAdded').then(
      () => {
        if (this.message()?.kind === 'info') this.quiet = { ...this.quiet, offer: '' };
      },
    );
  }

  protected deleteQuiet(id: number): Promise<void> {
    return this.run(this.http.delete<OwnedVenueDto>(`${this.base()}/quiet/${id}`), 'quietDeleted');
  }

  protected answer(gameId: number, confirm: boolean): Promise<void> {
    return this.run(
      this.http.post<OwnedVenueDto>(`${this.base()}/requests/${gameId}`, {
        confirm,
        answer: confirm ? '' : (this.answers[gameId] ?? '').trim(),
      }),
      confirm ? 'confirmed' : 'declined',
    );
  }

  private async run(request: Observable<OwnedVenueDto>, done: string): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.message.set(null);
    try {
      this.apply(await firstValueFrom(request));
      this.message.set({ kind: 'info', key: `clubVenue.done.${done}` });
    } catch (err) {
      const { code } = toApiError(err);
      if (code === 'UNAUTHENTICATED') return;
      this.message.set({
        kind: 'error',
        key: code === 'VALIDATION' ? 'clubVenue.errors.invalid' : `errors.${code}`,
      });
    } finally {
      this.busy.set(false);
    }
  }
}
