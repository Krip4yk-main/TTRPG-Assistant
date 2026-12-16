import { HttpClient } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, effect, inject, signal } from '@angular/core';
import { TranslatePipe } from '@ngx-translate/core';
import type { SponsorBlockDto, SponsorBlockItemDto } from '@nri/shared';
import { firstValueFrom } from 'rxjs';
import { PublicConfigStore } from '../../../core/config/public-config.store';
import { SponsorLogo } from '../../sponsors/sponsor-logo/sponsor-logo';

/**
 * Блок «Спонсор сайту» на пошуку ігор (План 90): один спонсор дня з підписом «Спонсор».
 * Без живого спонсора (прапорець конфігурації) — жодного запиту й нічого на сторінці.
 */
@Component({
  selector: 'nri-sponsor-block',
  imports: [SponsorLogo, TranslatePipe],
  templateUrl: './sponsor-block.html',
  styleUrl: './sponsor-block.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SponsorBlock {
  private readonly http = inject(HttpClient);
  private readonly on = inject(PublicConfigStore).sponsorBlock;
  protected readonly item = signal<SponsorBlockItemDto | null>(null);
  private loaded = false;

  constructor() {
    effect(() => {
      if (!this.on() || this.loaded) return;
      this.loaded = true;
      firstValueFrom(this.http.get<SponsorBlockDto>('/api/sponsor-block')).then(
        (r) => this.item.set(r.item),
        () => undefined,
      );
    });
  }
}
