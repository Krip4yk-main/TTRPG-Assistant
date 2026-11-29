import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type { Observable } from 'rxjs';
import type { PlayerArchiveDto, PlayerGamesDto } from '@nri/shared';

/** Тонкий шар над HTTP API «Моїх ігор» гравця. */
@Injectable({ providedIn: 'root' })
export class PlayerGamesApi {
  private readonly http = inject(HttpClient);

  get(): Observable<PlayerGamesDto> {
    return this.http.get<PlayerGamesDto>('/api/me/player-games');
  }

  archive(cursor: string): Observable<PlayerArchiveDto> {
    return this.http.get<PlayerArchiveDto>('/api/me/player-games/archive', { params: { cursor } });
  }
}
