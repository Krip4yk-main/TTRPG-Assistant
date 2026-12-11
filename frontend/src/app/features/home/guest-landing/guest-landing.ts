import { DOCUMENT } from '@angular/common';
import { ChangeDetectionStrategy, Component, DestroyRef, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { TranslatePipe } from '@ngx-translate/core';
import { LANDING_CITIES, type SearchGameCardDto } from '@nri/shared';
import { GamesApi } from '../../../core/games/games.api';
import { putJsonLd, websiteLd } from '../../../core/seo/json-ld';
import { GameCard } from '../../search/game-card/game-card';

/** Скільки ігор, що набирають гравців, показати на головній. */
export const LANDING_GAMES = 6;

/** Приклад «хто коли може»: рівень 0–3 (3 — можуть усі). Ілюстрація, не дані. */
const PICK: readonly { time: string; levels: readonly number[] }[] = [
  { time: '16:00', levels: [0, 1, 0, 1, 1, 2, 2] },
  { time: '18:00', levels: [1, 2, 1, 2, 2, 3, 2] },
  { time: '19:00', levels: [1, 2, 2, 3, 2, 3, 1] },
  { time: '20:00', levels: [0, 1, 2, 2, 1, 2, 0] },
];

/**
 * Головна для гостя (макет Г, 2026-12-02): біль майстра, двоє дверей (веду / шукаю), чим краще
 * за чат, ігри, що набирають гравців (блоку немає, якщо таких ігор немає), заклик спробувати.
 * Пошук ігор — `/games`; з параметрами пошуку `/` теж показує пошук.
 */
@Component({
  selector: 'nri-guest-landing',
  imports: [RouterLink, MatButtonModule, MatIconModule, TranslatePipe, GameCard],
  templateUrl: './guest-landing.html',
  styleUrl: './guest-landing.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class GuestLanding {
  private readonly api = inject(GamesApi);

  protected readonly pick = PICK;
  protected readonly days = [0, 1, 2, 3, 4, 5, 6];
  protected readonly compare = ['when', 'reminders', 'newcomers', 'reschedule'] as const;
  /** Найбільші міста — посилання на їхні добірки (решта — на сторінках добірок). */
  protected readonly cities = LANDING_CITIES.slice(0, 6);
  /** `null` — ще вантажимо (блок не показуємо, щоб не блимав порожнім). */
  protected readonly games = signal<SearchGameCardDto[] | null>(null);

  constructor() {
    // Назва сайту для пошуковиків (лише на головній для гостя).
    const doc = inject(DOCUMENT);
    const remove = putJsonLd(doc, 'nri-website-ld', websiteLd(doc.location.origin));
    inject(DestroyRef).onDestroy(remove);
    this.api.search({ hasFreeSlots: true, sort: 'soonest', limit: 12 }).subscribe({
      next: (res) =>
        this.games.set(
          res.items
            .filter((g): g is SearchGameCardDto => !('restricted' in g && g.restricted))
            .slice(0, LANDING_GAMES),
        ),
      error: () => this.games.set([]),
    });
  }
}
