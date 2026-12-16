import { HttpClient } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { RouterLink } from '@angular/router';
import { TranslatePipe } from '@ngx-translate/core';
import type { PosterDto, PosterItemDto } from '@nri/shared';
import { firstValueFrom } from 'rxjs';
import { eventDateLabel, eventTimeRange } from '../events/event-date';
import { NotFound } from '../not-found/not-found';

/**
 * «Афіша» (`/poster`, План 88): події партнерів (турніри, презентації…) разом з ігротеками
 * клубів, за датами. Кожен пункт підписано «Партнер». Порожньо — сторінки ніби не існує.
 */
@Component({
  selector: 'nri-poster-page',
  imports: [MatButtonModule, RouterLink, TranslatePipe, NotFound],
  templateUrl: './poster-page.html',
  styleUrl: './poster-page.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PosterPage {
  private readonly http = inject(HttpClient);

  protected readonly items = signal<PosterItemDto[] | null>(null);
  protected readonly loadFailed = signal(false);
  protected readonly dateLabel = eventDateLabel;

  /** Групи за датою, у порядку дат. */
  protected readonly days = computed(() => {
    const groups = new Map<string, PosterItemDto[]>();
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

  protected time(item: PosterItemDto): string {
    if (item.kind === 'convention') return '';
    return item.durationMinutes === null
      ? item.startTime
      : eventTimeRange(item.startTime, item.durationMinutes);
  }

  protected async load(): Promise<void> {
    this.loadFailed.set(false);
    try {
      const { items } = await firstValueFrom(this.http.get<PosterDto>('/api/poster'));
      this.items.set(items);
    } catch {
      this.loadFailed.set(true);
    }
  }
}
