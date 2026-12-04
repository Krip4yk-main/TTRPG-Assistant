import { HttpClient } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { RouterLink } from '@angular/router';
import { TranslatePipe } from '@ngx-translate/core';
import type { SponsorDto } from '@nri/shared';
import { firstValueFrom } from 'rxjs';
import { SponsorLogo } from '../sponsor-logo/sponsor-logo';

/**
 * Публічна сторінка «Спонсори» (`/sponsors/list`, доступна й гостям): опубліковані спонсори за
 * порядком — картки «світла табличка з логотипом + назва + опис», необов'язкова кнопка сайту
 * внизу картки. Під картками — запрошення «Стати спонсором» (на сторінку «Спонсорам»); порожній
 * список — лише запрошення з дружнім текстом.
 */
@Component({
  selector: 'nri-sponsors-list',
  imports: [MatButtonModule, MatIconModule, RouterLink, TranslatePipe, SponsorLogo],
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
