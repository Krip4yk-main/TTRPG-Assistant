import { HttpClient, HttpParams } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type { Observable } from 'rxjs';
import type {
  AdminPageDto,
  GuestReportDto,
  GuestReportInput,
  GuestReportStatus,
} from '@nri/shared';

/** Звернення без акаунта: подання (усі) і черга персоналу. */
@Injectable({ providedIn: 'root' })
export class GuestReportsApi {
  private readonly http = inject(HttpClient);

  submit(input: GuestReportInput): Observable<unknown> {
    return this.http.post('/api/reports', input);
  }

  list(
    status: GuestReportStatus | null,
    cursor?: number | null,
  ): Observable<AdminPageDto<GuestReportDto>> {
    let params = new HttpParams();
    if (status) params = params.set('status', status);
    if (cursor) params = params.set('cursor', cursor);
    return this.http.get<AdminPageDto<GuestReportDto>>('/api/admin/reports', { params });
  }

  process(id: number, note?: string): Observable<GuestReportDto> {
    return this.http.post<GuestReportDto>(`/api/admin/reports/${id}/process`, { note });
  }
}
