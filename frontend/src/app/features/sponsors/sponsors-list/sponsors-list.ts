import { HttpClient } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { RouterLink } from '@angular/router';
import { TranslatePipe } from '@ngx-translate/core';
import type { SponsorDto } from '@nri/shared';
import { firstValueFrom } from 'rxjs';
import { SponsorLogo } from '../sponsor-logo/sponsor-logo';

/**
 * Публічна сторінка «Спонсори» (`/sponsors/list`, доступна й гостям): опубліковані спонсори за
 * порядком — картки «логотип + назва + опис», необов'язкове посилання на сайт. Порожній
 * список — дружній текст і «Стати спонсором» (на сторінку «Спонсорам»).
 */
@Component({
  selector: 'nri-sponsors-list',
  imports: [MatButtonModule, RouterLink, TranslatePipe, SponsorLogo],
  templateUrl: './sponsors-list.html',
  styleUrl: './sponsors-list.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SponsorsList {
  private readonly http = inject(HttpClient);

  protected readonly sponsors = signal<SponsorDto[] | null>(null);
  protected readonly loadFailed = signal(false);

  constructor() {
    void this.load();
  }

  protected async load(): Promise<void> {
    this.loadFailed.set(false);
    try {
      const { items } = await firstValueFrom(
        this.http.get<{ items: SponsorDto[] }>('/api/sponsors'),
      );
      this.sponsors.set(items);
    } catch {
      this.loadFailed.set(true);
    }
  }
}
