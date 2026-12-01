import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import type { Observable } from 'rxjs';
import type { ChronicleDto, PlayAgainDto } from '@nri/shared';

/** Літопис людини (`/api/me/chronicle`) і «зіграти ще» (`/api/games/:id/play-again`). */
@Injectable({ providedIn: 'root' })
export class ChronicleApi {
  private readonly http = inject(HttpClient);

  /** Без року — останній, де щось було. */
  load(year: number | null): Observable<ChronicleDto> {
    return this.http.get<ChronicleDto>('/api/me/chronicle', {
      params: year === null ? {} : { year },
    });
  }

  playAgain(gameId: number): Observable<PlayAgainDto> {
    return this.http.get<PlayAgainDto>(`/api/games/${gameId}/play-again`);
  }

  setPlayAgain(gameId: number, wish: boolean): Observable<PlayAgainDto> {
    const url = `/api/games/${gameId}/play-again`;
    return wish ? this.http.put<PlayAgainDto>(url, null) : this.http.delete<PlayAgainDto>(url);
  }
}
