import { HttpClient } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, effect, inject, input, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { TranslatePipe } from '@ngx-translate/core';
import type { ShopKitDto } from '@nri/shared';
import { firstValueFrom } from 'rxjs';

/**
 * «Що потрібно для гри» (План 83): товари крамниць-партнерів для системи гри, з підписом
 * «Партнер». Посилання — через `/api/partner-items/:id/go` (лічильник переходів без людей).
 * Порожньо — нічого не показує; майстер і співмайстер можуть сховати блок на своїй грі.
 */
@Component({
  selector: 'nri-shop-kit',
  imports: [MatButtonModule, MatIconModule, TranslatePipe],
  templateUrl: './shop-kit.html',
  styleUrl: './shop-kit.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ShopKit {
  private readonly http = inject(HttpClient);

  readonly gameId = input.required<number>();

  protected readonly data = signal<ShopKitDto | null>(null);
  protected readonly busy = signal(false);
  protected readonly failed = signal(false);

  constructor() {
    effect(() => void this.load(this.gameId()));
  }

  protected link(itemId: number): string {
    return `/api/partner-items/${itemId}/go`;
  }

  private async load(gameId: number): Promise<void> {
    try {
      this.data.set(await firstValueFrom(this.http.get<ShopKitDto>(this.url(gameId))));
    } catch {
      // Блок необов'язковий: збій — просто не показуємо.
      this.data.set(null);
    }
  }

  protected async setHidden(hidden: boolean): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.failed.set(false);
    try {
      this.data.set(
        await firstValueFrom(this.http.put<ShopKitDto>(this.url(this.gameId()), { hidden })),
      );
    } catch {
      this.failed.set(true);
    } finally {
      this.busy.set(false);
    }
  }

  private url(gameId: number): string {
    return `/api/games/${gameId}/shop-kit`;
  }
}
