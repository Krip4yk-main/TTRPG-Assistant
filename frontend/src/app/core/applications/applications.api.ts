import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type { Observable } from 'rxjs';
import type {
  ApplicationBanInput,
  ApplicationDto,
  ApplicationInput,
  ConstraintResponseInput,
  FinishedApplicationStatus,
  GameApplicationsOverviewDto,
  GameApplicationsPageDto,
  MyApplicationsOverviewDto,
  MyApplicationsPageDto,
} from '@nri/shared';

/** Тонкий шар над HTTP API заявок (гравця й майстра). */
@Injectable({ providedIn: 'root' })
export class ApplicationsApi {
  private readonly http = inject(HttpClient);

  apply(gameId: number, input: ApplicationInput): Observable<ApplicationDto> {
    return this.http.post<ApplicationDto>(`/api/games/${gameId}/applications`, input);
  }

  /** Відкликати власну `pending`-заявку. */
  withdraw(id: number): Observable<ApplicationDto> {
    return this.http.delete<ApplicationDto>(`/api/applications/${id}`);
  }

  /** Живі заявки — усі, завершені — перша сторінка кожного статусу (План 77). */
  overview(): Observable<MyApplicationsOverviewDto> {
    return this.http.get<MyApplicationsOverviewDto>('/api/me/applications/overview');
  }

  /** Наступна сторінка завершених заявок статусу `status`. */
  history(status: FinishedApplicationStatus, before: number): Observable<MyApplicationsPageDto> {
    return this.http.get<MyApplicationsPageDto>('/api/me/applications/history', {
      params: { status, before },
    });
  }

  /** Заявки на гру майстру: рішення й склад — усі, розглянуті — перша сторінка (План 77). */
  gameOverview(gameId: number): Observable<GameApplicationsOverviewDto> {
    return this.http.get<GameApplicationsOverviewDto>(`/api/games/${gameId}/applications/overview`);
  }

  /** Наступна сторінка розглянутих заявок на гру статусу `status`. */
  gameHistory(
    gameId: number,
    status: FinishedApplicationStatus,
    before: number,
  ): Observable<GameApplicationsPageDto> {
    return this.http.get<GameApplicationsPageDto>(`/api/games/${gameId}/applications/history`, {
      params: { status, before },
    });
  }

  approve(id: number): Observable<ApplicationDto> {
    return this.http.post<ApplicationDto>(`/api/applications/${id}/approve`, {});
  }

  reject(id: number): Observable<ApplicationDto> {
    return this.http.post<ApplicationDto>(`/api/applications/${id}/reject`, {});
  }

  /** Відхилити заявку й заблокувати заявника: у цій грі чи в усіх іграх майстра. */
  ban(id: number, input: ApplicationBanInput): Observable<ApplicationDto> {
    return this.http.post<ApplicationDto>(`/api/applications/${id}/ban`, input);
  }

  /** Відповідь майстра на обмеження гравця (до й після затвердження). */
  respond(
    id: number,
    constraintId: string,
    input: ConstraintResponseInput,
  ): Observable<ApplicationDto> {
    return this.http.put<ApplicationDto>(
      `/api/applications/${id}/constraints/${constraintId}`,
      input,
    );
  }
}
