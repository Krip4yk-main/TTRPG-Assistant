import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { TourCard } from '../tour-card/tour-card';
import { TourService } from '../tour.service';

/** Навчання (у відкладеному блоці кореня): пускає рушій; картка — окремий чанк, лише коли є що показати. */
@Component({
  selector: 'nri-tour-host',
  imports: [TourCard],
  templateUrl: './tour-host.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TourHost {
  private readonly tour = inject(TourService);
  protected readonly open = computed(() => this.tour.card() !== null && this.tour.texts() !== null);

  constructor() {
    this.tour.start();
  }
}
