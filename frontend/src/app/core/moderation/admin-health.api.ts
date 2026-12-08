import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type { Observable } from 'rxjs';
import type { HealthServicesResponse } from '@nri/shared';

/** «Стан сервісів» в адмінці (План 75): знімок і позачергова перевірка. */
@Injectable({ providedIn: 'root' })
export class AdminHealthApi {
  private readonly http = inject(HttpClient);

  snapshot(): Observable<HealthServicesResponse> {
    return this.http.get<HealthServicesResponse>('/api/admin/health');
  }

  /** Позачергова перевірка зовнішніх (сервер сам відкидає надто часті). */
  check(): Observable<HealthServicesResponse> {
    return this.http.post<HealthServicesResponse>('/api/admin/health/check', {});
  }
}
