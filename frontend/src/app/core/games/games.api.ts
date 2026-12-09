import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type { Observable } from 'rxjs';
import type {
  GameAction,
  GameDto,
  GameInput,
  GamePatch,
  GameTransitionDto,
  GameViewDto,
  MyDeadGameDto,
  MyDeadGamesDto,
  FinishedGameStatus,
  MyGamesOverviewDto,
  MyGamesPageDto,
  PauseInput,
  ResumeInput,
  ScheduleRuleInput,
  SearchFiltersInput,
  SearchGmsDto,
  SearchGmsInput,
  SearchResultDto,
} from '@nri/shared';

/** Тонкий шар над HTTP API ігор. */
@Injectable({ providedIn: 'root' })
export class GamesApi {
  private readonly http = inject(HttpClient);

  /** Створює чернетку. */
  create(input: GameInput): Observable<GameDto> {
    return this.http.post<GameDto>('/api/games', input);
  }

  update(id: number, patch: GamePatch): Observable<GameDto> {
    return this.http.patch<GameDto>(`/api/games/${id}`, patch);
  }

  get(id: number): Observable<GameViewDto> {
    return this.http.get<GameViewDto>(`/api/games/${id}`);
  }

  /** Публічний пошук (`calendar.mode = 'mine'` — лише з сесією). */
  search(filters: SearchFiltersInput): Observable<SearchResultDto> {
    return this.http.post<SearchResultDto>('/api/games/search', filters);
  }

  /** Майстри для фільтра пошуку (POST: у `filters` може бути власний календар). */
  searchGms(input: SearchGmsInput): Observable<SearchGmsDto> {
    return this.http.post<SearchGmsDto>('/api/games/search/gms', input);
  }

  /**
   * «Мої ігри» майстра: картки з кількістю учасників і нових заявок. Поточні — усі, завершені й
   * скасовані — перша сторінка (План 77).
   */
  mine(): Observable<MyGamesOverviewDto> {
    return this.http.get<MyGamesOverviewDto>('/api/games/mine/overview');
  }

  /** Наступна сторінка минулих ігор майстра статусу `status`. */
  mineHistory(status: FinishedGameStatus, before: number): Observable<MyGamesPageDto> {
    return this.http.get<MyGamesPageDto>('/api/games/mine/history', {
      params: { status, before },
    });
  }

  /** Нове правило розкладу кампанії (майбутні сесії з правила перебудовуються). */
  changeSchedule(id: number, input: ScheduleRuleInput): Observable<GameDto> {
    return this.http.put<GameDto>(`/api/games/${id}/schedule`, input);
  }

  /** Ваншот → кампанія чи модуль (`input.kind`) з новим правилом регулярності. */
  convertToCampaign(id: number, input: ScheduleRuleInput): Observable<GameDto> {
    return this.http.post<GameDto>(`/api/games/${id}/convert-to-campaign`, input);
  }

  /** Опублікований модуль → кампанія (розклад і учасники ті самі). */
  makeCampaign(id: number): Observable<GameDto> {
    return this.http.post<GameDto>(`/api/games/${id}/kind`, { kind: 'campaign' });
  }

  /** Копія гри майстра: нова чернетка (без учасників, сесій і паузи). */
  clone(id: number): Observable<GameDto> {
    return this.http.post<GameDto>(`/api/games/${id}/clone`, {});
  }

  transition(id: number, action: GameAction): Observable<GameTransitionDto> {
    return this.http.post<GameTransitionDto>(`/api/games/${id}/${action}`, {});
  }

  /** Пауза кампейну (`recruiting|started` → `paused`): причина й необов'язкове пояснення. */
  pause(id: number, input: PauseInput): Observable<GameDto> {
    return this.http.post<GameDto>(`/api/games/${id}/pause`, input);
  }

  /**
   * Продовжити кампейн після паузи з датою першої сесії; `recruit` — оголосити донабір.
   * Перший старт (пауза з набору) може мати `warning: 'BELOW_MIN_PLAYERS'`.
   */
  resume(id: number, input: ResumeInput): Observable<GameTransitionDto> {
    return this.http.post<GameTransitionDto>(`/api/games/${id}/resume`, input);
  }

  /** Ігри майстра з позначками «давно не проводилась» / «мертва» / «підозріла». */
  myDeadGames(): Observable<MyDeadGamesDto> {
    return this.http.get<MyDeadGamesDto>('/api/me/dead-games');
  }

  /** «Все ок»: знімає позначку «мертва» (повернеться через 14 днів, якщо сесій не буде). */
  stillAlive(id: number): Observable<MyDeadGameDto> {
    return this.http.post<MyDeadGameDto>(`/api/games/${id}/still-alive`, {});
  }

  /** Закрити гру з позначкою: набір → скасована, почата → завершена. */
  closeDead(id: number): Observable<GameTransitionDto> {
    return this.http.post<GameTransitionDto>(`/api/games/${id}/close-dead`, {});
  }
}
