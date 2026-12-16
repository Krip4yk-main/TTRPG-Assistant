import { ChangeDetectionStrategy, Component, computed, input, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { TranslatePipe } from '@ngx-translate/core';
import { VENUE_OFFERS_SHOWN, type VenueOfferDto } from '@nri/shared';

/**
 * Пропозиції закладів біля варіанта часу (План 87): усі, що збігаються з варіантом; перші дві
 * видно, решта — під «ще N». Підпис «Пропозиція закладу» (Закон «Про рекламу»).
 */
@Component({
  selector: 'nri-venue-offers',
  imports: [MatButtonModule, TranslatePipe],
  templateUrl: './venue-offers.html',
  styleUrl: './venue-offers.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class VenueOffers {
  readonly offers = input<VenueOfferDto[]>([]);

  protected readonly expanded = signal(false);
  protected readonly shown = computed(() =>
    this.expanded() ? this.offers() : this.offers().slice(0, VENUE_OFFERS_SHOWN),
  );
  protected readonly more = computed(() => Math.max(0, this.offers().length - VENUE_OFFERS_SHOWN));
}
