import { HttpClient } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, effect, inject, input, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { TranslatePipe } from '@ngx-translate/core';
import type { PartnerGameDto, PartnerGamesDto, SearchFiltersInput } from '@nri/shared';
import { AuthStore } from '../../../core/auth/auth.store';
import { PublicConfigStore } from '../../../core/config/public-config.store';
import { formatDateTime, viewerTimeZone } from '../../../core/i18n/dates';

/** Гравець сховав чужі ігри на цьому пристрої. */
export const PARTNER_GAMES_HIDDEN_KEY = 'nri.partnerGamesHidden';

function readHidden(): boolean {
  try {
    return localStorage.getItem(PARTNER_GAMES_HIDDEN_KEY) === '1';
  } catch {
    return false;
  }
}

/**
 * Блок «Ігри з сайтів партнерів» під результатами пошуку (План 93): ті самі фільтри; перехід —
 * через `/api/partner-games/:id/go` (лічильник) на сторінку гри на сайті партнера. Без живого
 * обміну — жодного запиту. Гравець може сховати блок (запам'ятовується на пристрої).
 */
@Component({
  selector: 'nri-partner-games',
  imports: [MatButtonModule, TranslatePipe],
  templateUrl: './partner-games.html',
  styleUrl: './partner-games.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PartnerGames {
  private readonly http = inject(HttpClient);
  private readonly auth = inject(AuthStore);
  protected readonly on = inject(PublicConfigStore).gameExchange;
  /** Тіло пошуку ігор без курсора; `null` — пошук ще не почався. */
  readonly filters = input<SearchFiltersInput | null>(null);
  protected readonly items = signal<PartnerGameDto[]>([]);
  protected readonly hidden = signal(readHidden());
  private seq = 0;

  constructor() {
    effect(() => {
      const f = this.filters();
      // Вхід чи вихід змінює вікові обмеження (16+) — перечитуємо.
      this.auth.me();
      const run = ++this.seq;
      if (!this.on() || this.hidden() || !f) {
        this.items.set([]);
        return;
      }
      const body: SearchFiltersInput = { ...f };
      delete body.cursor;
      delete body.limit;
      this.http.post<PartnerGamesDto>('/api/partner-games/search', body).subscribe({
        next: (r) => {
          if (run === this.seq) this.items.set(r.applicable ? r.items : []);
        },
        error: () => {
          if (run === this.seq) this.items.set([]);
        },
      });
    });
  }

  /** Час найближчої сесії в поясі глядача; `null` — дату ще не призначено. */
  protected when(g: PartnerGameDto): string | null {
    return g.startsAt ? formatDateTime(g.startsAt, viewerTimeZone(this.auth.me())) : null;
  }

  protected goUrl(g: PartnerGameDto): string {
    return `/api/partner-games/${g.id}/go`;
  }

  protected setHidden(value: boolean): void {
    try {
      if (value) localStorage.setItem(PARTNER_GAMES_HIDDEN_KEY, '1');
      else localStorage.removeItem(PARTNER_GAMES_HIDDEN_KEY);
    } catch {
      // приватний режим: лише до перезавантаження
    }
    this.hidden.set(value);
  }
}
