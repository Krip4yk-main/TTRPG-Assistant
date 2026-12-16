import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type { VenueOfferDto, VenueOffersDto } from '@nri/shared';
import { firstValueFrom } from 'rxjs';
import { PublicConfigStore } from '../../../core/config/public-config.store';

/** Пропозиції закладів для варіантів часу гри (План 87). */
export interface VenueOffersResult {
  hidden: boolean;
  canHide: boolean;
  byStart: Map<string, VenueOfferDto[]>;
}

/**
 * Пропозиції закладів (тихі години) для варіантів часу гри. Без закладів на сайті — нічого не
 * запитує. Ключ мапи — `start` як його передали (ISO).
 */
@Injectable({ providedIn: 'root' })
export class VenueOffersApi {
  private readonly http = inject(HttpClient);
  private readonly config = inject(PublicConfigStore);

  async load(gameId: number, starts: string[]): Promise<VenueOffersResult | null> {
    if (!this.config.venues() || starts.length === 0) return null;
    try {
      const dto = await firstValueFrom(
        this.http.post<VenueOffersDto>(`/api/games/${gameId}/venue-offers`, {
          starts: [...new Set(starts)].slice(0, 60),
        }),
      );
      return {
        hidden: dto.hidden,
        canHide: dto.canHide,
        byStart: new Map(dto.items.map((i) => [i.start, i.offers])),
      };
    } catch {
      // Пропозиції — додаток: збій просто їх не показує.
      return null;
    }
  }

  async setHidden(gameId: number, hidden: boolean): Promise<void> {
    await firstValueFrom(this.http.put(`/api/games/${gameId}/venue-offers`, { hidden }));
  }
}
