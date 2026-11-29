import { DOCUMENT } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { TourService } from '../tour.service';

/**
 * Рядок під шапкою: навчання іншої ролі, коли людина вперше перемкнулась на її вид (чи відкрила
 * «Нова гра»). Показується раз; «Показати» / «Не треба».
 */
@Component({
  selector: 'nri-tour-offer',
  imports: [MatButtonModule, MatIconModule],
  templateUrl: './tour-offer.html',
  styleUrl: './tour-offer.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[class.empty]': '!row()' },
})
export class TourOffer {
  private readonly tour = inject(TourService);
  private readonly doc = inject(DOCUMENT);

  protected readonly busy = signal(false);
  protected readonly row = computed(() => {
    const role = this.tour.offer();
    const texts = this.tour.texts()?.offer;
    return role && texts ? { text: texts[role], show: texts.show, dismiss: texts.dismiss } : null;
  });

  protected async show(): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    await this.tour.showOffer();
    this.busy.set(false);
  }

  protected dismiss(): void {
    this.tour.dismissOffer();
    // Рядок зник разом із кнопкою — фокус на вміст сторінки.
    this.doc.getElementById('main-content')?.focus({ preventScroll: true });
  }
}
