import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type { Observable } from 'rxjs';
import type { AppealInput, BanDataAction, BanDataDto } from '@nri/shared';

/**
 * Апеляція заблокованого користувача. Без сесії — лише за одноразовим токеном з
 * помилки `ACCOUNT_BANNED`: 201 `{ id }`; 409 `APPEAL_EXISTS` — уже надіслано;
 * 401 — токен недійсний чи прострочений; 403 — акаунт уже розблоковано.
 */
@Injectable({ providedIn: 'root' })
export class AppealsApi {
  private readonly http = inject(HttpClient);

  create(input: AppealInput): Observable<{ id: number }> {
    return this.http.post<{ id: number }>('/api/appeals', input);
  }

  /** «Мої дані» заблокованого за дозволом у куці (видається з `ACCOUNT_BANNED`); 404 — немає. */
  data(): Observable<BanDataDto> {
    return this.http.get<BanDataDto>('/api/appeals/data');
  }

  /** Видалити чи стерти: 404 — дозвіл уже недійсний, 403 — дія недоступна. */
  removeData(action: BanDataAction): Observable<unknown> {
    return this.http.post('/api/appeals/data', { action, confirm: true });
  }

  /** Прибрати дозвіл із цього пристрою. */
  forgetData(): Observable<unknown> {
    return this.http.delete('/api/appeals/data');
  }
}
