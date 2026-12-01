import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import type { Observable } from 'rxjs';
import type { MyInviteDto, MyPlayerRequestDto, PlayerRequestInput, PlayersDto } from '@nri/shared';

/** Черга гравців: мій запит (`/api/me/looking`), список для майстра (`/api/players`), запрошення. */
@Injectable({ providedIn: 'root' })
export class PlayerRequestsApi {
  private readonly http = inject(HttpClient);

  mine(): Observable<MyPlayerRequestDto> {
    return this.http.get<MyPlayerRequestDto>('/api/me/looking');
  }

  save(body: PlayerRequestInput): Observable<MyPlayerRequestDto> {
    return this.http.put<MyPlayerRequestDto>('/api/me/looking', body);
  }

  pause(): Observable<MyPlayerRequestDto> {
    return this.http.post<MyPlayerRequestDto>('/api/me/looking/pause', null);
  }

  remove(): Observable<MyPlayerRequestDto> {
    return this.http.delete<MyPlayerRequestDto>('/api/me/looking');
  }

  /** Без гри — перша з ігор майстра, що набирають. */
  players(gameId: number | null): Observable<PlayersDto> {
    return this.http.get<PlayersDto>('/api/players', {
      params: gameId === null ? {} : { gameId },
    });
  }

  invite(publicId: string, gameId: number): Observable<void> {
    return this.http.post<void>(`/api/players/${encodeURIComponent(publicId)}/invite`, { gameId });
  }

  myInvite(gameId: number): Observable<MyInviteDto> {
    return this.http.get<MyInviteDto>(`/api/games/${gameId}/invite`);
  }

  decline(gameId: number): Observable<MyInviteDto> {
    return this.http.delete<MyInviteDto>(`/api/games/${gameId}/invite`);
  }
}
