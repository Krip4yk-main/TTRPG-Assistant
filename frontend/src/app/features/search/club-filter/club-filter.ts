import { HttpClient } from '@angular/common/http';
import {
  ChangeDetectionStrategy,
  Component,
  effect,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { TranslatePipe } from '@ngx-translate/core';
import { firstValueFrom } from 'rxjs';

/**
 * Плашка «Ігри клубу «…»» над результатами пошуку (`?club=`, План 84) з кнопкою «Прибрати».
 * Назву бере з публічного списку партнерів; не знайшлося — «клубу».
 */
@Component({
  selector: 'nri-club-filter',
  imports: [MatButtonModule, MatIconModule, TranslatePipe],
  templateUrl: './club-filter.html',
  styleUrl: './club-filter.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ClubFilter {
  private readonly http = inject(HttpClient);

  readonly clubId = input.required<number>();
  readonly cleared = output<void>();

  protected readonly name = signal<string | null>(null);

  constructor() {
    effect(() => void this.load(this.clubId()));
  }

  private async load(id: number): Promise<void> {
    try {
      const club = await firstValueFrom(
        this.http.get<{ id: number; name: string }>(`/api/clubs/${id}`),
      );
      this.name.set(club.name);
    } catch {
      this.name.set(null);
    }
  }
}
