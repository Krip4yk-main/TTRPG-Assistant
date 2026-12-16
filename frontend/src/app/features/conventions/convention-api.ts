import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type {
  ConventionCreateInput,
  ConventionDto,
  ConventionPatchInput,
  ConventionSheetsDto,
  ConventionSlotInput,
  OwnerConventionsDto,
} from '@nri/shared';
import { firstValueFrom } from 'rxjs';

/** Запити конвентів (План 91). */
@Injectable({ providedIn: 'root' })
export class ConventionApi {
  private readonly http = inject(HttpClient);

  get(id: number | string): Promise<ConventionDto> {
    return firstValueFrom(this.http.get<ConventionDto>(`/api/conventions/${id}`));
  }
  listOwned(partnerId: number | string): Promise<OwnerConventionsDto> {
    return firstValueFrom(
      this.http.get<OwnerConventionsDto>(`/api/clubs/${partnerId}/conventions`),
    );
  }
  create(partnerId: number | string, body: ConventionCreateInput): Promise<ConventionDto> {
    return firstValueFrom(
      this.http.post<ConventionDto>(`/api/clubs/${partnerId}/conventions`, body),
    );
  }
  patch(id: number, body: ConventionPatchInput): Promise<ConventionDto> {
    return firstValueFrom(this.http.patch<ConventionDto>(`/api/conventions/${id}`, body));
  }
  remove(id: number): Promise<void> {
    return firstValueFrom(this.http.delete<void>(`/api/conventions/${id}`));
  }
  addRoom(id: number, name: string): Promise<ConventionDto> {
    return firstValueFrom(this.http.post<ConventionDto>(`/api/conventions/${id}/rooms`, { name }));
  }
  deleteRoom(roomId: number): Promise<ConventionDto> {
    return firstValueFrom(this.http.delete<ConventionDto>(`/api/convention-rooms/${roomId}`));
  }
  addSlot(id: number, body: ConventionSlotInput): Promise<ConventionDto> {
    return firstValueFrom(this.http.post<ConventionDto>(`/api/conventions/${id}/slots`, body));
  }
  patchSlot(slotId: number, body: { seats?: number }): Promise<ConventionDto> {
    return firstValueFrom(this.http.patch<ConventionDto>(`/api/convention-slots/${slotId}`, body));
  }
  deleteSlot(slotId: number): Promise<ConventionDto> {
    return firstValueFrom(this.http.delete<ConventionDto>(`/api/convention-slots/${slotId}`));
  }
  signUp(slotId: number): Promise<ConventionDto> {
    return firstValueFrom(
      this.http.post<ConventionDto>(`/api/convention-slots/${slotId}/signups`, {}),
    );
  }
  cancel(slotId: number): Promise<ConventionDto> {
    return firstValueFrom(
      this.http.delete<ConventionDto>(`/api/convention-slots/${slotId}/signups`),
    );
  }
  sheets(id: number | string, day: string): Promise<ConventionSheetsDto> {
    return firstValueFrom(
      this.http.get<ConventionSheetsDto>(`/api/conventions/${id}/sheets`, { params: { day } }),
    );
  }
}

/** Дні конвенту від першого до останнього (`YYYY-MM-DD`). */
export function conventionDays(startsOn: string, endsOn: string): string[] {
  const out: string[] = [];
  const d = new Date(`${startsOn}T00:00:00Z`);
  while (out.length < 7) {
    const iso = d.toISOString().slice(0, 10);
    if (iso > endsOn) break;
    out.push(iso);
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

/** Причини відмови сервера, для яких є власний текст (`conventions.errors.<reason>`). */
export const CONVENTION_REASONS = new Set([
  'convention_not_live',
  'date_past',
  'bad_range',
  'bad_day',
  'bad_time',
  'bad_room',
  'room_not_empty',
  'user_not_found',
  'seats_below_signed',
  'signup_closed',
  'own_slot',
  'overlap',
  'limit',
  'too_many',
  'after_partnership',
]);

/** Ключ повідомлення про помилку запиту конвенту. */
export function conventionErrorKey(code: string, details: unknown): string {
  const reason = (details as { reason?: string } | undefined)?.reason;
  if (code === 'VALIDATION')
    return reason && CONVENTION_REASONS.has(reason)
      ? `conventions.errors.${reason}`
      : 'conventions.errors.invalid';
  return `errors.${code}`;
}
