import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type { Observable } from 'rxjs';
import type { AchievementSettings, MyAchievementsDto, UserAchievementsDto } from '@nri/shared';

/** Ачівки: власні (`/api/me/achievements`) і публічні (`/api/users/:publicId/achievements`). */
@Injectable({ providedIn: 'root' })
export class AchievementsApi {
  private readonly http = inject(HttpClient);

  mine(): Observable<MyAchievementsDto> {
    return this.http.get<MyAchievementsDto>('/api/me/achievements');
  }

  ofUser(publicId: string): Observable<UserAchievementsDto> {
    return this.http.get<UserAchievementsDto>(
      `/api/users/${encodeURIComponent(publicId)}/achievements`,
    );
  }

  /** Лише змінене. */
  saveSettings(patch: Partial<AchievementSettings>): Observable<MyAchievementsDto> {
    return this.http.put<MyAchievementsDto>('/api/me/achievements/settings', patch);
  }
}
