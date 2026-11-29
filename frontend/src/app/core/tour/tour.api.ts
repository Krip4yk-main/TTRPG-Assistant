import { DOCUMENT } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type { TourAction, TourDto } from '@nri/shared';
import type { Observable } from 'rxjs';

const TOUR_URL = '/api/me/tour';

/** `/api/me/tour` — стан навчання на акаунті (План 35). */
@Injectable({ providedIn: 'root' })
export class TourApi {
  private readonly http = inject(HttpClient);
  private readonly doc = inject(DOCUMENT);

  get(): Observable<TourDto> {
    return this.http.get<TourDto>(TOUR_URL);
  }

  act(action: TourAction): Observable<TourDto> {
    return this.http.post<TourDto>(TOUR_URL, { action });
  }

  /** Вкладка закривається: запит переживає сторінку (`sendBeacon` не несе заголовка CSRF). */
  actAndLeave(action: TourAction): void {
    const csrf = /(?:^|; )nri_csrf=([^;]*)/.exec(this.doc.cookie)?.[1] ?? '';
    const headers = { 'Content-Type': 'application/json', 'X-CSRF-Token': decode(csrf) };
    const body = JSON.stringify({ action });
    void this.doc.defaultView
      ?.fetch(TOUR_URL, { method: 'POST', keepalive: true, headers, body })
      .catch(() => undefined);
  }
}

function decode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
