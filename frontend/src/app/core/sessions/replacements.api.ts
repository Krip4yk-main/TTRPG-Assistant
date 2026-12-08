import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type { Observable } from 'rxjs';
import type { ReplacementCallResultDto, ReplacementStatusDto } from '@nri/shared';

/** «Покликати на заміну» (План 74): майстер чи співмайстер. */
@Injectable({ providedIn: 'root' })
export class ReplacementsApi {
  private readonly http = inject(HttpClient);

  status(sessionId: number): Observable<ReplacementStatusDto> {
    return this.http.get<ReplacementStatusDto>(`/api/sessions/${sessionId}/replacement`);
  }

  call(sessionId: number): Observable<ReplacementCallResultDto> {
    return this.http.post<ReplacementCallResultDto>(`/api/sessions/${sessionId}/replacement`, {});
  }
}
