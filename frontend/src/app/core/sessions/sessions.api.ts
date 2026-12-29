import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { map, type Observable } from 'rxjs';
import {
  SESSIONS_EARLIER_HEADER,
  type CancelSessionInput,
  type ExtendSessionInput,
  type EarlierSessionsDto,
  type FinishSessionInput,
  type NewSessionInput,
  type PastSessionInput,
  type RescheduleSessionInput,
  type RsvpStatus,
  type SessionDto,
  type SessionPeopleDto,
  type SessionRecordInput,
  type SessionSummaryInput,
  type SessionWindowSlotsDto,
} from '@nri/shared';

/** Список сесій; `hasEarlier` — є ще раніші (`earlier`). */
export interface SessionsPage {
  items: SessionDto[];
  hasEarlier: boolean;
}

/** Тонкий шар над HTTP API сесій гри. */
@Injectable({ providedIn: 'root' })
export class SessionsApi {
  private readonly http = inject(HttpClient);

  /**
   * Сесії гри (минулі 30 діб, усі майбутні й незавершені) — майстру й активним учасникам.
   * Без заголовка (старий бекенд) раніших немає.
   */
  listPage(gameId: number): Observable<SessionsPage> {
    return this.http
      .get<SessionDto[]>(`/api/games/${gameId}/sessions`, { observe: 'response' })
      .pipe(
        map((res) => ({
          items: res.body ?? [],
          hasEarlier: res.headers.get(SESSIONS_EARLIER_HEADER) === '1',
        })),
      );
  }

  /** Те саме без ознаки раніших — для вибору серед майбутніх сесій. */
  list(gameId: number): Observable<SessionDto[]> {
    return this.listPage(gameId).pipe(map((page) => page.items));
  }

  /** Раніші сесії (решта, якої немає в `listPage`), новіші першими. */
  earlier(gameId: number, cursor: string | null, limit: number): Observable<EarlierSessionsDto> {
    return this.http.get<EarlierSessionsDto>(`/api/games/${gameId}/sessions/earlier`, {
      params: { limit, ...(cursor ? { cursor } : {}) },
    });
  }

  reschedule(id: number, input: RescheduleSessionInput): Observable<SessionDto> {
    return this.http.post<SessionDto>(`/api/sessions/${id}/reschedule`, input);
  }

  /**
   * Сесія з приблизним часом (лише майстер): хто може на кожен 30-хв старт у вікні (лише
   * майбутні старти).
   */
  windowSlots(id: number): Observable<SessionWindowSlotsDto> {
    return this.http.get<SessionWindowSlotsDto>(`/api/sessions/${id}/window-slots`);
  }

  cancel(id: number, input: CancelSessionInput): Observable<SessionDto> {
    return this.http.post<SessionDto>(`/api/sessions/${id}/cancel`, input);
  }

  /** Відповідь учасника на майбутню сесію: «буду» / «не зможу». */
  rsvp(id: number, status: RsvpStatus): Observable<SessionDto> {
    return this.http.put<SessionDto>(`/api/sessions/${id}/rsvp`, { status });
  }

  /** Виправити проведену сесію: коли була, скільки тривала, хто був (лише майстер). */
  record(id: number, input: SessionRecordInput): Observable<SessionDto> {
    return this.http.put<SessionDto>(`/api/sessions/${id}/record`, input);
  }

  /** Додати майбутню сесію поза розкладом (майстер чи співмайстер модуля або кампанії). */
  add(gameId: number, input: NewSessionInput): Observable<SessionDto> {
    return this.http.post<SessionDto>(`/api/games/${gameId}/sessions`, input);
  }

  /** Додати минулу сесію, зіграну поза сайтом (лише майстер модуля чи кампанії). */
  addPast(gameId: number, input: PastSessionInput): Observable<SessionDto> {
    return this.http.post<SessionDto>(`/api/games/${gameId}/past-sessions`, input);
  }

  /** Кого можна відмітити на сесії; `null` — нова минула сесія. */
  people(gameId: number, sessionId: number | null): Observable<SessionPeopleDto> {
    return this.http.get<SessionPeopleDto>(`/api/games/${gameId}/session-people`, {
      params: sessionId === null ? {} : { session: sessionId },
    });
  }

  /** «Не відбулася» (лише майстер); `null` — додану вручну минулу сесію прибрано. */
  notHeld(id: number): Observable<SessionDto | null> {
    return this.http.post<SessionDto | null>(`/api/sessions/${id}/not-held`, {});
  }

  /** X-Card: анонімний сигнал майстру під час сесії (лише активний учасник; 204). */
  xCard(id: number): Observable<void> {
    return this.http.post<void>(`/api/sessions/${id}/x-card`, {});
  }

  /** Продовжити сесію, що йде, на `minutes` (крок 30 хв); зсуває й автозавершення. */
  extend(id: number, input: ExtendSessionInput): Observable<SessionDto> {
    return this.http.post<SessionDto>(`/api/sessions/${id}/extend`, input);
  }

  /** Завершити сесію, що вже почалась: присутність кожного учасника + підсумок. */
  finish(id: number, input: FinishSessionInput): Observable<SessionDto> {
    return this.http.post<SessionDto>(`/api/sessions/${id}/finish`, input);
  }

  /** Задати чи змінити підсумок проведеної сесії (лише майстер); порожній — прибрати. */
  setSummary(id: number, input: SessionSummaryInput): Observable<SessionDto> {
    return this.http.put<SessionDto>(`/api/sessions/${id}/summary`, input);
  }

  /** Один раз надіслати підсумок учасникам, що були в грі на час сесії. */
  sendSummary(id: number): Observable<SessionDto> {
    return this.http.post<SessionDto>(`/api/sessions/${id}/summary/send`, {});
  }
}
