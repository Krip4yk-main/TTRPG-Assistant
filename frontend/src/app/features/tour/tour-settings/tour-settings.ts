import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  inject,
  signal,
} from '@angular/core';
import { Router } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { TranslatePipe } from '@ngx-translate/core';
import type { TourRole } from '@nri/shared';
import { TourService } from '../tour.service';

/**
 * Розділ «Навчання» налаштувань акаунта: продовжити, пройти ще раз, показати нове, навчання іншої ролі.
 * Стану немає (збій, старий бекенд) — розділу немає.
 */
@Component({
  selector: 'nri-tour-settings',
  imports: [MatButtonModule, TranslatePipe],
  templateUrl: './tour-settings.html',
  styleUrl: './tour-settings.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TourSettings {
  private readonly tour = inject(TourService);
  protected readonly dto = this.tour.dto;
  protected readonly busy = signal(false);
  protected readonly failed = signal(false);

  constructor() {
    const router = inject(Router);
    const host = inject<ElementRef<HTMLElement>>(ElementRef);
    const injector = inject(Injector);
    void this.tour.ensureLoaded().then(() => {
      // Нагадування веде просто сюди; розділ з'являється, коли стан уже є.
      if (router.parseUrl(router.url).fragment !== 'tour') return;
      afterNextRender(() => host.nativeElement.scrollIntoView({ block: 'center' }), { injector });
    });
  }

  protected resume = () => this.open({ type: 'resume' });
  protected reset = () => this.open({ type: 'reset' });
  protected showNew = () => this.open({ type: 'startNew' });
  protected showRole = (role: TourRole) => this.open({ type: 'startRole', role });

  private async open(action: Parameters<TourService['open']>[0]): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.failed.set(false);
    this.failed.set(!(await this.tour.open(action)));
    this.busy.set(false);
  }
}
