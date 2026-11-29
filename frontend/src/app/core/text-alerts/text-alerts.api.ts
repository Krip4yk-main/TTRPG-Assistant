import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type { Observable } from 'rxjs';
import type { MyTextAlertDto, TextCheckDto } from '@nri/shared';

/** Мої попередження про тексти й перевірка тексту без збереження (План 37). */
@Injectable({ providedIn: 'root' })
export class TextAlertsApi {
  private readonly http = inject(HttpClient);

  mine(): Observable<{ items: MyTextAlertDto[] }> {
    return this.http.get<{ items: MyTextAlertDto[] }>('/api/me/text-alerts');
  }

  falseAlarm(id: number): Observable<void> {
    return this.http.post<void>(`/api/me/text-alerts/${id}/false-alarm`, null);
  }

  check(text: string): Observable<TextCheckDto> {
    return this.http.post<TextCheckDto>('/api/text-check', { text });
  }
}
