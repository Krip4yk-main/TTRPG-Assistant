import { HttpClient } from '@angular/common/http';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatSelectModule } from '@angular/material/select';
import { TranslatePipe } from '@ngx-translate/core';
import { GAME_PARTNER_CLUBS_MAX, type GameClubsDto } from '@nri/shared';
import { firstValueFrom } from 'rxjs';
import { AuthStore } from '../../../../core/auth/auth.store';
import { PublicConfigStore } from '../../../../core/config/public-config.store';

/**
 * Розділ «Клуб» у формі гри (План 84): основний клуб (або «Поза клубом») і партнерські — з клубів,
 * де майстер підтверджений. Немає з чого обирати — розділу не видно. Зберігається окремим
 * запитом після збереження гри (`save`).
 */
@Component({
  selector: 'nri-game-clubs-field',
  imports: [FormsModule, MatFormFieldModule, MatSelectModule, TranslatePipe],
  templateUrl: './clubs-field.html',
  styleUrl: './clubs-field.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class GameClubsField {
  private readonly http = inject(HttpClient);
  private readonly auth = inject(AuthStore);
  private readonly config = inject(PublicConfigStore);

  /** Гра, що редагується; `null` — нова. */
  readonly gameId = input<number | null>(null);

  protected readonly options = signal<GameClubsDto['options']>([]);
  protected readonly allPartners = signal<GameClubsDto['partnerOptions']>([]);
  protected readonly mainId = signal<number | null>(null);
  protected readonly partnerIds = signal<number[]>([]);
  protected readonly max = GAME_PARTNER_CLUBS_MAX;
  /** Що було на сервері (щоб не слати запит без змін). */
  private saved: { mainId: number | null; partnerIds: number[] } = { mainId: null, partnerIds: [] };
  private loadedFor: number | null | undefined = undefined;

  /** Партнерські — будь-які клуби з живою співпрацею, крім основного. */
  protected readonly partnerOptions = computed(() =>
    this.allPartners().filter((o) => o.id !== this.mainId()),
  );

  constructor() {
    // Лише тим, хто в клубах (`me.clubs`): решті розділу немає й запиту теж.
    effect(() => {
      const id = this.gameId();
      // Лише коли змінилась гра: оновлення сесії (`me`) не скидає ще не збережений вибір.
      const any = this.auth.me()?.clubs || this.config.clubs();
      if (any && id !== this.loadedFor) void this.load(id);
    });
  }

  private async load(gameId: number | null): Promise<void> {
    // Нова гра стала збереженою (той самий вибір) — не перечитуємо, щоб не скинути вибір.
    if (this.loadedFor !== undefined && this.loadedFor === null && gameId !== null) return;
    this.loadedFor = gameId;
    try {
      const url = gameId === null ? '/api/clubs/options' : `/api/games/${gameId}/clubs`;
      const dto = await firstValueFrom(this.http.get<GameClubsDto>(url));
      this.options.set(dto.options);
      this.allPartners.set(dto.partnerOptions ?? []);
      this.mainId.set(dto.mainId);
      this.partnerIds.set(dto.partnerIds);
      this.saved = { mainId: dto.mainId, partnerIds: dto.partnerIds };
    } catch {
      // Не майстер гри (співмайстер) чи сервер без клубів — розділу просто немає.
      this.options.set([]);
    }
  }

  protected setMain(id: number | null): void {
    this.mainId.set(id);
    if (id === null) this.partnerIds.set([]);
    else this.partnerIds.update((ids) => ids.filter((x) => x !== id));
  }

  protected setPartners(ids: number[]): void {
    this.partnerIds.set(ids.slice(0, GAME_PARTNER_CLUBS_MAX));
  }

  /** Зберігає вибір для гри `gameId`, якщо він змінився. */
  async save(gameId: number): Promise<void> {
    if (this.options().length === 0 && this.allPartners().length === 0) return;
    const body = {
      mainId: this.mainId(),
      partnerIds: this.mainId() === null ? [] : this.partnerIds(),
    };
    const same =
      body.mainId === this.saved.mainId &&
      body.partnerIds.length === this.saved.partnerIds.length &&
      body.partnerIds.every((id) => this.saved.partnerIds.includes(id));
    if (same) return;
    const dto = await firstValueFrom(
      this.http.put<GameClubsDto>(`/api/games/${gameId}/clubs`, body),
    );
    this.saved = { mainId: dto.mainId, partnerIds: dto.partnerIds };
  }
}
