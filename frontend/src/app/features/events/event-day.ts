import { HttpClient } from '@angular/common/http';
import { FormsModule } from '@angular/forms';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { isContactPhone, rememberPhone, rememberedPhone } from '../../core/text/contact-phone';
import { ChangeDetectionStrategy, Component, effect, inject, input, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { RouterLink } from '@angular/router';
import { TranslatePipe } from '@ngx-translate/core';
import type { ClubEventDayDto, ClubEventTableDto } from '@nri/shared';
import { firstValueFrom, type Observable } from 'rxjs';
import { toApiError } from '../../core/api/api-error';
import { AuthStore } from '../../core/auth/auth.store';
import { returnToParams } from '../../core/auth/return-to';
import { NotFound } from '../not-found/not-found';
import { eventDateLabel, eventTimeRange } from './event-date';

/**
 * День ігротеки (`/events/:id/:date`, План 85): столи з майстрами й місцями; хто ввійшов —
 * записується на стіл чи в чергу, скасовує запис. Гість бачить усе й заклик увійти.
 */
@Component({
  selector: 'nri-event-day',
  imports: [
    FormsModule,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
    RouterLink,
    TranslatePipe,
    NotFound,
  ],
  templateUrl: './event-day.html',
  styleUrl: './event-day.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class EventDay {
  private readonly http = inject(HttpClient);
  protected readonly auth = inject(AuthStore);

  readonly id = input.required<string>();
  readonly date = input.required<string>();

  protected readonly day = signal<ClubEventDayDto | null>(null);
  protected readonly notFound = signal(false);
  protected readonly loadFailed = signal(false);
  protected readonly busy = signal(false);
  protected readonly message = signal<{ kind: 'info' | 'error'; key: string } | null>(null);
  protected readonly dateLabel = eventDateLabel;
  protected readonly timeRange = eventTimeRange;

  constructor() {
    effect(() => void this.load(this.id(), this.date()));
  }

  protected loginParams(): ReturnType<typeof returnToParams> {
    return returnToParams(`/events/${this.id()}/${this.date()}`);
  }

  /** Я вже на якомусь столі цього дня — інші кнопки «Записатися» ховаємо. */
  protected signedElsewhere(t: ClubEventTableDto): boolean {
    return !t.mine && (this.day()?.tables.some((x) => !!x.mine) ?? false);
  }

  protected retry(): void {
    void this.load(this.id(), this.date());
  }

  /** Мій стіл (я його майстер) — записатися як гравець не можна, кнопки немає. */
  protected ownTable(t: ClubEventTableDto): boolean {
    return t.gm.publicId === this.auth.me()?.publicId;
  }

  private async load(id: string, date: string): Promise<void> {
    this.notFound.set(false);
    this.loadFailed.set(false);
    try {
      this.day.set(
        await firstValueFrom(this.http.get<ClubEventDayDto>(`/api/events/${id}/${date}`)),
      );
    } catch (err) {
      if (toApiError(err).code === 'NOT_FOUND') this.notFound.set(true);
      else this.loadFailed.set(true);
    }
  }

  /** Телефон для клубу (обов'язковий у записі) — бачить лише клуб. */
  protected phone = rememberedPhone();
  protected readonly phoneOk = isContactPhone;

  /** Є стіл, на який людина ще не записана — є куди записатися. */
  protected canSignAny(d: ClubEventDayDto): boolean {
    return d.tables.some((t) => !t.mine);
  }

  protected signUp(t: ClubEventTableDto): Promise<void> {
    if (!isContactPhone(this.phone)) {
      this.message.set({ kind: 'error', key: 'events.phoneInvalid' });
      return Promise.resolve();
    }
    rememberPhone(this.phone);
    return this.run(
      this.http.post<ClubEventDayDto>(`/api/club-event-tables/${t.id}/signups`, {
        date: this.date(),
        phone: this.phone.trim(),
      }),
      (day) => {
        const mine = day.tables.find((x) => x.id === t.id)?.mine;
        this.message.set({ kind: 'info', key: `events.done.${mine ?? 'signed'}` });
      },
    );
  }

  protected cancel(t: ClubEventTableDto): Promise<void> {
    return this.run(
      this.http.delete<ClubEventDayDto>(`/api/club-event-tables/${t.id}/signups/${this.date()}`),
      () => this.message.set({ kind: 'info', key: 'events.done.cancelled' }),
    );
  }

  private async run(request: Observable<ClubEventDayDto>, after: (d: ClubEventDayDto) => void) {
    if (this.busy()) return;
    this.busy.set(true);
    this.message.set(null);
    try {
      const day = await firstValueFrom(request);
      this.day.set(day);
      after(day);
    } catch (err) {
      const { code, details } = toApiError(err);
      if (code === 'UNAUTHENTICATED') return;
      const reason = (details as { reason?: unknown } | undefined)?.reason;
      this.message.set({
        kind: 'error',
        key:
          reason === 'own_table'
            ? 'events.errors.ownTable'
            : reason === 'already_signed'
              ? 'events.errors.alreadySigned'
              : `errors.${code}`,
      });
    } finally {
      this.busy.set(false);
    }
  }
}
