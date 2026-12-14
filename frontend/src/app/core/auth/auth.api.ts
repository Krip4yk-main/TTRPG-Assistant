import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { devLoginMode } from '../../../environments/runtime-config';
import { throwError, type Observable } from 'rxjs';
import { TrafficOrigin } from '../traffic/traffic-origin';
import { withReturnTo } from './return-to';
import type {
  ChangeTimezoneInput,
  AcceptLegalInput,
  AccountRestoredDto,
  CompleteProfileInput,
  DevLoginInput,
  IdentityDto,
  IdentityProvider,
  MeDto,
  RestorableAccountDto,
  UpdateAvatarInput,
  ViewMode,
} from '@nri/shared';

/** Дані Telegram Login Widget (передаються бекенду як є для перевірки підпису). */
export type TelegramAuthData = Record<string, string | number>;

export type OAuthMode = 'login' | 'link';

/** Тонкий шар над HTTP API автентифікації та профілю. */
@Injectable({ providedIn: 'root' })
export class AuthApi {
  private readonly http = inject(HttpClient);
  private readonly origin = inject(TrafficOrigin);

  me(): Observable<MeDto> {
    return this.http.get<MeDto>('/api/me');
  }

  /** Перше завантаження: гість — `null` (204), без помилки 401 у консолі. */
  meOrGuest(): Observable<MeDto | null> {
    return this.http.get<MeDto | null>('/api/me', { headers: { 'X-Nri-Optional-Auth': '1' } });
  }

  /** `returnTo` бекенд запам'ятає лише для відновлення видаленого акаунта. */
  telegramLogin(data: TelegramAuthData, returnTo?: string): Observable<{ user: MeDto }> {
    return this.http.post<{ user: MeDto }>(withReturnTo('/api/auth/telegram', returnTo), data);
  }

  /**
   * Dev-вхід без OAuth — лише в режимі `local`. Гілка за build-time константою: у збірках
   * beta/prod шлях ендпоінта до бандла не потрапляє.
   */
  devLogin(input: DevLoginInput, returnTo?: string): Observable<{ user: MeDto }> {
    if (devLoginMode !== 'local') return throwError(() => new Error('disabled'));
    return this.http.post<{ user: MeDto }>(withReturnTo('/api/auth/dev-login', returnTo), input);
  }

  logout(): Observable<unknown> {
    return this.http.post('/api/auth/logout', {});
  }

  logoutAll(): Observable<unknown> {
    return this.http.post('/api/auth/logout-all', {});
  }

  completeProfile(input: CompleteProfileInput): Observable<MeDto> {
    return this.http.post<MeDto>('/api/me/complete-profile', input);
  }

  changeNickname(nickname: string): Observable<MeDto> {
    return this.http.patch<MeDto>('/api/me/nickname', { nickname });
  }

  changeBirthDate(birthDate: string): Observable<MeDto> {
    return this.http.patch<MeDto>('/api/me/birth-date', { birthDate });
  }

  /**
   * Пояс акаунта; за бажанням — перенести позначки календаря й сесії своїх ігор (План 66).
   * Без цього позначки лишаються тим самим «настінним» часом (R5).
   */
  changeTimezone(input: ChangeTimezoneInput): Observable<MeDto> {
    return this.http.patch<MeDto>('/api/me/timezone', input);
  }

  /** Джерело аватара; `customUrl` — лише для `custom`. */
  changeAvatar(input: UpdateAvatarInput): Observable<MeDto> {
    return this.http.put<MeDto>('/api/me/avatar', input);
  }

  /** «Вид за замовчуванням» — з яким видом відкриваються нові вкладки. */
  changeDefaultView(defaultView: ViewMode): Observable<MeDto> {
    return this.http.patch<MeDto>('/api/me/default-view', { defaultView });
  }

  /**
   * Приватні «Мої межі» (замінює весь список). `consent` — редакція щойно даної згоди; порожній
   * список згоду відкликає.
   */
  changeMyLimits(limits: string[], consent?: string): Observable<MeDto> {
    return this.http.put<MeDto>('/api/me/limits', { limits, ...(consent ? { consent } : {}) });
  }

  /** «Завантажити мої дані» (JSON). */
  exportData(): Observable<Blob> {
    return this.http.get('/api/me/export', { responseType: 'blob' });
  }

  /** Прийняти чинну редакцію умов чи політики. */
  acceptLegal(input: AcceptLegalInput): Observable<MeDto> {
    return this.http.post<MeDto>('/api/me/legal', input);
  }

  unlinkIdentity(provider: IdentityProvider): Observable<{ identities: IdentityDto[] }> {
    return this.http.delete<{ identities: IdentityDto[] }>(
      `/api/me/identities/${encodeURIComponent(provider)}`,
    );
  }

  /** Видалення з можливістю відновити. Не `DELETE /api/me`: старий бекенд ним стирає остаточно. */
  deleteAccount(): Observable<unknown> {
    return this.http.post('/api/me/delete', {});
  }

  /** «Стерти назавжди» власний акаунт (незворотно). */
  eraseAccount(): Observable<unknown> {
    return this.http.post('/api/me/erase', {});
  }

  /** Видалений акаунт, на який у цього браузера є дозвіл; немає дозволу — 404. */
  restorableAccount(): Observable<RestorableAccountDto> {
    return this.http.get<RestorableAccountDto>('/api/auth/restore');
  }

  restoreAccount(): Observable<AccountRestoredDto> {
    return this.http.post<AccountRestoredDto>('/api/auth/restore', {});
  }

  /** «Стерти назавжди» вже видалений акаунт (за дозволом). */
  eraseDeletedAccount(): Observable<unknown> {
    return this.http.post('/api/auth/restore/erase', {});
  }

  /** Відмова від відновлення: дозвіл гаситься. */
  cancelRestore(): Observable<unknown> {
    return this.http.delete('/api/auth/restore');
  }

  telegramLinkToken(): Observable<{ url: string }> {
    return this.http.post<{ url: string }>('/api/me/telegram-link-token', {});
  }

  /** URL для повної навігації браузера (OAuth-редирект, не XHR). */
  googleStartUrl(mode: OAuthMode, returnTo: string): string {
    const q = new URLSearchParams({ mode, returnTo: this.origin.withVia(returnTo) });
    return `/api/auth/google/start?${q.toString()}`;
  }

  /** Те саме для Telegram (вмикається `telegramOidc`; інакше — віджет). */
  telegramStartUrl(mode: OAuthMode, returnTo: string): string {
    const q = new URLSearchParams({ mode, returnTo: this.origin.withVia(returnTo) });
    return `/api/auth/telegram/start?${q.toString()}`;
  }

  /** Те саме для Discord (вмикається `providers.discord` з `/api/public-config`). */
  discordStartUrl(mode: OAuthMode, returnTo: string): string {
    const q = new URLSearchParams({ mode, returnTo: this.origin.withVia(returnTo) });
    return `/api/auth/discord/start?${q.toString()}`;
  }
}
