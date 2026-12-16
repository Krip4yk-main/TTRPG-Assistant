import { HttpClient } from '@angular/common/http';
import {
  isContactPhone,
  rememberPhone,
  rememberedPhone,
} from '../../../../core/text/contact-phone';
import { ChangeDetectionStrategy, Component, effect, inject, input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { TranslatePipe } from '@ngx-translate/core';
import type { GameVenueChoiceDto } from '@nri/shared';
import { firstValueFrom } from 'rxjs';
import { PublicConfigStore } from '../../../../core/config/public-config.store';

/**
 * Розділ «Заклад» у формі офлайн-гри (План 86): заклад міста гри й примітка для закладу; вибір
 * — це запит столу, заклад підтверджує. Лише для збереженої гри (місто й формат — з сервера) і
 * лише коли на сайті є заклади. Зберігається окремим запитом після збереження гри (`save`).
 */
@Component({
  selector: 'nri-game-venue-field',
  imports: [FormsModule, MatFormFieldModule, MatInputModule, MatSelectModule, TranslatePipe],
  templateUrl: './venue-field.html',
  styleUrl: './venue-field.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class GameVenueField {
  private readonly http = inject(HttpClient);
  private readonly config = inject(PublicConfigStore);

  readonly gameId = input<number | null>(null);
  /** Формат у формі зараз: онлайн — розділу немає. */
  readonly offline = input(false);
  /** Місто у формі зараз: змінилось — після збереження гри заклади перечитуються. */
  readonly city = input<string | null>(null);

  protected readonly choice = signal<GameVenueChoiceDto | null>(null);
  protected venueId = 0;
  protected note = '';
  /** Телефон для закладу (обов'язковий у запиті столу) — бачить лише заклад. */
  protected phone = rememberedPhone();
  private saved = { venueId: 0, note: '', phone: '' };
  protected readonly phoneOk = isContactPhone;
  private loadedFor: number | null = null;
  private loadedCity: string | null = null;

  constructor() {
    effect(() => {
      const id = this.gameId();
      if (this.config.venues() && id !== null && id !== this.loadedFor) void this.load(id);
    });
  }

  private async load(id: number): Promise<void> {
    this.loadedFor = id;
    this.loadedCity = this.city();
    try {
      const dto = await firstValueFrom(this.http.get<GameVenueChoiceDto>(`/api/games/${id}/venue`));
      this.choice.set(dto);
      this.venueId = dto.current?.venue.id ?? 0;
      this.note = dto.current?.note ?? '';
      this.phone = dto.current?.phone ?? rememberedPhone();
      this.saved = { venueId: this.venueId, note: this.note, phone: dto.current?.phone ?? '' };
    } catch {
      this.choice.set(null);
    }
  }

  /** Тихі години обраного закладу (План 87): показуємо під вибором. */
  protected selectedQuiet(c: GameVenueChoiceDto) {
    const id = Number(this.venueId);
    const quiet = c.options.find((o) => o.id === id)?.quiet ?? [];
    return quiet.length ? quiet : null;
  }

  /** Обраний раніше заклад, якого вже немає серед доступних (щоб вибір не загубився). */
  protected currentOutside(c: GameVenueChoiceDto): GameVenueChoiceDto['current'] {
    const cur = c.current;
    return cur && !c.options.some((o) => o.id === cur.venue.id) ? cur : null;
  }

  /** Обрано заклад, а телефону немає — форму не зберігаємо (інакше запит мовчки не піде). */
  needsPhone(): boolean {
    return (
      !!this.choice() && this.offline() && !!Number(this.venueId) && !isContactPhone(this.phone)
    );
  }

  /** Зберігає вибір для гри, якщо він змінився. */
  async save(gameId: number): Promise<void> {
    if (!this.choice() || !this.offline()) return;
    // Місто змінили в цьому ж збереженні — заклади старого міста вже не підходять.
    if ((this.city() ?? '') !== (this.loadedCity ?? '')) {
      const wanted = this.venueId;
      await this.load(gameId);
      if (!this.choice()?.options.some((o) => o.id === Number(wanted))) return;
      this.venueId = wanted;
    }
    const next = {
      venueId: Number(this.venueId) || 0,
      note: this.note.trim(),
      phone: this.phone.trim(),
    };
    if (
      next.venueId === this.saved.venueId &&
      next.note === this.saved.note &&
      (next.venueId === 0 || next.phone === this.saved.phone)
    )
      return;
    // Без телефону заклад не прийме запит — сервер відмовить; кажемо одразу.
    if (next.venueId && !isContactPhone(next.phone)) throw new Error('venue phone');
    const dto = await firstValueFrom(
      this.http.put<GameVenueChoiceDto>(`/api/games/${gameId}/venue`, {
        venueId: next.venueId || null,
        note: next.note,
        phone: next.venueId ? next.phone : null,
      }),
    );
    if (next.venueId) rememberPhone(next.phone);
    this.choice.set(dto);
    this.saved = next;
  }
}
