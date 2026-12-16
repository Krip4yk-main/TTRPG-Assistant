import { HttpClient } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, effect, inject, input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { RouterLink } from '@angular/router';
import { TranslatePipe } from '@ngx-translate/core';
import type { OwnerPosterDto, PartnerEventInput } from '@nri/shared';
import { firstValueFrom, type Observable } from 'rxjs';
import { toApiError } from '../../../core/api/api-error';
import { eventDateLabel } from '../../events/event-date';

/** Причини відмови сервера, для яких є власний текст. */
const KNOWN_REASONS = new Set(['date_past', 'poster_not_live', 'after_partnership', 'too_many']);

/**
 * Афіша партнера для власника (`/my-clubs/:id/poster`, План 88): майбутні події партнера —
 * додати (назва, дата, час, місце, посилання, опис) і видалити.
 */
@Component({
  selector: 'nri-club-poster',
  imports: [
    FormsModule,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
    RouterLink,
    TranslatePipe,
  ],
  templateUrl: './club-poster.html',
  styleUrl: './club-poster.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ClubPoster {
  private readonly http = inject(HttpClient);

  readonly id = input.required<string>();

  protected readonly data = signal<OwnerPosterDto | null>(null);
  protected readonly notFound = signal(false);
  protected readonly loadFailed = signal(false);
  protected readonly busy = signal(false);
  protected readonly message = signal<{ kind: 'info' | 'error'; key: string } | null>(null);
  protected readonly dateLabel = eventDateLabel;
  protected form = { title: '', date: '', startTime: '19:00', place: '', url: '', description: '' };

  constructor() {
    effect(() => void this.load(this.id()));
  }

  private base(): string {
    return `/api/clubs/${this.id()}/poster`;
  }

  protected async load(id: string = this.id()): Promise<void> {
    this.data.set(null);
    this.notFound.set(false);
    this.loadFailed.set(false);
    try {
      this.data.set(await firstValueFrom(this.http.get<OwnerPosterDto>(`/api/clubs/${id}/poster`)));
    } catch (err) {
      if (toApiError(err).code === 'NOT_FOUND') this.notFound.set(true);
      else this.loadFailed.set(true);
    }
  }

  protected async add(): Promise<void> {
    const f = this.form;
    const body: PartnerEventInput = {
      title: f.title.trim(),
      date: f.date,
      startTime: f.startTime,
      place: f.place.trim(),
      url: f.url.trim() || null,
      description: f.description.trim(),
    };
    const ok = await this.run(this.http.post<OwnerPosterDto>(this.base(), body), 'added');
    if (ok) this.form = { ...this.form, title: '', place: '', url: '', description: '' };
  }

  protected remove(eventId: number): Promise<boolean> {
    return this.run(this.http.delete<OwnerPosterDto>(`${this.base()}/${eventId}`), 'deleted');
  }

  private async run(request: Observable<OwnerPosterDto>, done: string): Promise<boolean> {
    if (this.busy()) return false;
    this.busy.set(true);
    this.message.set(null);
    try {
      this.data.set(await firstValueFrom(request));
      this.message.set({ kind: 'info', key: `clubPoster.done.${done}` });
      return true;
    } catch (err) {
      const { code, details } = toApiError(err);
      if (code === 'UNAUTHENTICATED') return false;
      const reason = (details as { reason?: string } | undefined)?.reason;
      this.message.set({
        kind: 'error',
        key:
          code === 'VALIDATION'
            ? reason && KNOWN_REASONS.has(reason)
              ? `clubPoster.errors.${reason}`
              : 'clubPoster.errors.invalid'
            : `errors.${code}`,
      });
      return false;
    } finally {
      this.busy.set(false);
    }
  }
}
