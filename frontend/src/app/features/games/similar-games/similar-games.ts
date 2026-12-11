import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  type OnInit,
  signal,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { type Params, RouterLink } from '@angular/router';
import { TranslatePipe } from '@ngx-translate/core';
import {
  landingCityByName,
  type GameViewDto,
  type PublicGameDto,
  type RestrictedGameDto,
  type SearchFiltersInput,
  type SearchGameCardDto,
} from '@nri/shared';
import { firstValueFrom } from 'rxjs';
import { AuthStore } from '../../../core/auth/auth.store';
import { CatalogStore } from '../../../core/catalog/catalog.store';
import { GamesApi } from '../../../core/games/games.api';
import { GameCard } from '../../search/game-card/game-card';

/** Скільки схожих ігор показуємо. */
export const SIMILAR_LIMIT = 3;

/**
 * «Схожі відкриті ігри» під грою, до якої вже не потрапити (завершена, скасована, набір закрито
 * чи місць немає): спершу та сама система, бракує — той самий формат. Посилання з каналу чи
 * старого допису не веде в глухий кут. Нічого не знайшлося — блоку немає.
 */
@Component({
  selector: 'nri-similar-games',
  imports: [MatButtonModule, RouterLink, TranslatePipe, GameCard],
  templateUrl: './similar-games.html',
  styleUrl: './similar-games.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SimilarGames implements OnInit {
  readonly game = input.required<GameViewDto>();

  private readonly api = inject(GamesApi);
  private readonly catalog = inject(CatalogStore);
  private readonly auth = inject(AuthStore);

  protected readonly signedIn = this.auth.isAuthenticated;
  protected readonly items = signal<(SearchGameCardDto | RestrictedGameDto)[]>([]);

  /**
   * Куди веде «Більше схожих ігор»: добірка системи з каталогу; без неї — добірка міста (наживо) чи
   * онлайн-ігор; місто без добірки — пошук ігор наживо в цьому місті.
   */
  protected readonly more = computed<{ link: string[]; query: Params | null }>(() => {
    const g = this.game() as PublicGameDto;
    const slug = g.system
      ? this.catalog.catalog()?.systems.find((s) => s.id === g.system!.id)?.slug
      : undefined;
    if (slug) return { link: ['/games/system', slug], query: null };
    if (g.format !== 'offline') return { link: ['/games/online'], query: null };
    const city = g.city ? landingCityByName(g.city) : undefined;
    if (city) return { link: ['/games/city', city.slug], query: null };
    return {
      link: ['/games'],
      query: g.city ? { format: 'offline', city: g.city } : { format: 'offline' },
    };
  });

  ngOnInit(): void {
    void this.catalog.load();
    void this.load();
  }

  private async load(): Promise<void> {
    const g = this.game() as PublicGameDto;
    const tries: SearchFiltersInput[] = [];
    if (g.system) tries.push({ systemIds: [g.system.id] });
    if (g.format) tries.push({ format: g.format });
    const found: (SearchGameCardDto | RestrictedGameDto)[] = [];
    for (const filters of tries) {
      try {
        const res = await firstValueFrom(
          this.api.search({ ...filters, sort: 'soonest', limit: SIMILAR_LIMIT + 1 }),
        );
        for (const c of res.items) {
          if (c.id !== g.id && !found.some((x) => x.id === c.id)) found.push(c);
        }
      } catch {
        // Не вдалося — просто менше схожих ігор (блок допоміжний).
      }
      if (found.length >= SIMILAR_LIMIT) break;
    }
    this.items.set(found.slice(0, SIMILAR_LIMIT));
  }
}
