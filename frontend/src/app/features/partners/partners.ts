import { HttpClient } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { Meta } from '@angular/platform-browser';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { RouterLink } from '@angular/router';
import { TranslatePipe } from '@ngx-translate/core';
import type { PartnerDto } from '@nri/shared';
import { firstValueFrom } from 'rxjs';
import { NotFound } from '../not-found/not-found';
import { SponsorLogo } from '../sponsors/sponsor-logo/sponsor-logo';

/**
 * Публічна сторінка «Партнери» (`/partners`, План 82): партнери з живою співпрацею, за назвою.
 * Кожна картка підписана «Партнер» (Закон «Про рекламу»). Поки партнерів немає, сторінки ніби
 * не існує — показуємо «не знайдено» (посилання в підвалі теж немає).
 */
@Component({
  selector: 'nri-partners',
  imports: [MatButtonModule, MatIconModule, RouterLink, TranslatePipe, SponsorLogo, NotFound],
  templateUrl: './partners.html',
  styleUrl: './partners.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class Partners {
  private readonly http = inject(HttpClient);
  private readonly meta = inject(Meta);

  protected readonly partners = signal<PartnerDto[] | null>(null);
  protected readonly loadFailed = signal(false);

  constructor() {
    void this.load();
  }

  protected async load(): Promise<void> {
    this.loadFailed.set(false);
    try {
      const { items } = await firstValueFrom(
        this.http.get<{ items: PartnerDto[] }>('/api/partners'),
      );
      this.partners.set(items);
      // Порожня сторінка — «не знайдено»: не індексувати (наступна навігація поставить своє).
      if (items.length === 0) this.meta.updateTag({ name: 'robots', content: 'noindex' });
    } catch {
      this.loadFailed.set(true);
    }
  }
}
