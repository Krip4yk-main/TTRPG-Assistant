import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type { Observable } from 'rxjs';
import type {
  ProfileDto,
  ProfileGameRole,
  ProfileGamesPageDto,
  ProfileInput,
  PublicProfileDto,
} from '@nri/shared';

/** Профілі: власний (`/api/me/profile`) і публічні (`/api/users/:publicId`). */
@Injectable({ providedIn: 'root' })
export class ProfileApi {
  private readonly http = inject(HttpClient);

  getPublic(publicId: string): Observable<PublicProfileDto> {
    return this.http.get<PublicProfileDto>(`/api/users/${encodeURIComponent(publicId)}`);
  }

  /** Наступна сторінка ігор профілю (`offset` — скільки вже показано). */
  games(publicId: string, role: ProfileGameRole, offset: number): Observable<ProfileGamesPageDto> {
    return this.http.get<ProfileGamesPageDto>(`/api/users/${encodeURIComponent(publicId)}/games`, {
      params: { role, offset },
    });
  }

  /** Сховати (`true`) чи показати (`false`) гру в історії власного профілю. */
  setHistoryHidden(gameId: number, hidden: boolean): Observable<void> {
    const url = `/api/me/history/${gameId}/hidden`;
    return hidden ? this.http.put<void>(url, null) : this.http.delete<void>(url);
  }

  getMine(): Observable<ProfileDto> {
    return this.http.get<ProfileDto>('/api/me/profile');
  }

  /** Часткове оновлення; `privacy` зливається по ключах. */
  update(patch: ProfileInput): Observable<ProfileDto> {
    return this.http.patch<ProfileDto>('/api/me/profile', patch);
  }
}
