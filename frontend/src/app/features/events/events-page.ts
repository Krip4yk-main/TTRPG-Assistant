import { HttpClient } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { RouterLink } from '@angular/router';
import { TranslatePipe } from '@ngx-translate/core';
import type { ClubEventDayDto } from '@nri/shared';
import { firstValueFrom } from 'rxjs';
import { NotFound } from '../not-found/not-found';
import { eventDateLabel, eventTimeRange } from './event-date';

/**
 * «Ігротеки» (`/events`, План 85): відкриті ігротеки клубів на 28 днів наперед, за датами.
 * Немає жодної — сторінки ніби не існує («не знайдено»).
 */
@Component({
  selector: 'nri-events-page',
  imports: [MatButtonModule, RouterLink, TranslatePipe, NotFound],
  templateUrl: './events-page.html',
  styleUrl: './events-page.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class EventsPage {
  private readonly http = inject(HttpClient);

  protected readonly items = signal<ClubEventDayDto[] | null>(null);
  protected readonly loadFailed = signal(false);
  protected readonly dateLabel = eventDateLabel;
  protected readonly timeRange = eventTimeRange;

  /** Групи за датою, у порядку дат. */
  protected readonly days = computed(() => {
    const groups = new Map<string, ClubEventDayDto[]>();
    for (const item of this.items() ?? []) {
      const list = groups.get(item.date) ?? [];
      list.push(item);
      groups.set(item.date, list);
    }
    return [...groups.entries()].map(([date, events]) => ({ date, events }));
  });

  constructor() {
    void this.load();
  }

  protected async load(): Promise<void> {
    this.loadFailed.set(false);
    try {
      const { items } = await firstValueFrom(
        this.http.get<{ items: ClubEventDayDto[] }>('/api/events'),
      );
      this.items.set(items);
    } catch {
      this.loadFailed.set(true);
    }
  }
}
