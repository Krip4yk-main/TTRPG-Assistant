import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  signal,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { RouterLink } from '@angular/router';
import { TranslatePipe } from '@ngx-translate/core';
import type { ConventionDto, ConventionSlotDto } from '@nri/shared';
import { toApiError } from '../../../core/api/api-error';
import { AuthStore } from '../../../core/auth/auth.store';
import { eventDateLabel } from '../../events/event-date';
import { NotFound } from '../../not-found/not-found';
import { ConventionApi, conventionDays, conventionErrorKey } from '../convention-api';

/**
 * Сторінка конвенту (`/conventions/:id`, План 91): розклад по днях і залах, запис на слот,
 * черга, скасування. Організатор бачить посилання на керування й аркуші.
 */
@Component({
  selector: 'nri-convention-page',
  imports: [MatButtonModule, NotFound, RouterLink, TranslatePipe],
  templateUrl: './convention-page.html',
  styleUrl: './convention-page.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ConventionPage {
  private readonly api = inject(ConventionApi);
  protected readonly signedIn = inject(AuthStore).isAuthenticated;

  readonly id = input.required<string>();

  protected readonly data = signal<ConventionDto | null>(null);
  protected readonly notFound = signal(false);
  protected readonly loadFailed = signal(false);
  protected readonly busy = signal(false);
  protected readonly message = signal<{ kind: 'info' | 'error'; key: string } | null>(null);
  protected readonly dateLabel = eventDateLabel;

  /** Дні з їхніми слотами (за часом), у кожного — назва залу. */
  protected readonly days = computed(() => {
    const d = this.data();
    if (!d) return [];
    const rooms = new Map(d.rooms.map((r) => [r.id, r.name]));
    return conventionDays(d.startsOn, d.endsOn).map((day) => ({
      day,
      slots: d.slots
        .filter((s) => s.day === day)
        .map((s) => ({ ...s, room: rooms.get(s.roomId) ?? '' })),
    }));
  });

  constructor() {
    effect(() => void this.load(this.id()));
  }

  protected async load(id: string = this.id()): Promise<void> {
    this.loadFailed.set(false);
    try {
      this.data.set(await this.api.get(id));
    } catch (err) {
      if (toApiError(err).code === 'NOT_FOUND') this.notFound.set(true);
      else this.loadFailed.set(true);
    }
  }

  protected full(s: ConventionSlotDto): boolean {
    return s.taken >= s.seats || s.queued > 0;
  }

  protected signUp(s: ConventionSlotDto): Promise<void> {
    return this.run(() => this.api.signUp(s.id), 'signed');
  }

  protected cancel(s: ConventionSlotDto): Promise<void> {
    return this.run(() => this.api.cancel(s.id), 'cancelled');
  }

  private async run(call: () => Promise<ConventionDto>, done: string): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.message.set(null);
    try {
      this.data.set(await call());
      this.message.set({ kind: 'info', key: `conventions.done.${done}` });
    } catch (err) {
      const { code, details } = toApiError(err);
      if (code !== 'UNAUTHENTICATED')
        this.message.set({ kind: 'error', key: conventionErrorKey(code, details) });
    } finally {
      this.busy.set(false);
    }
  }
}
