import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type { Observable } from 'rxjs';
import type {
  BlacklistEntryDto,
  GameBanDto,
  LeaveGameInput,
  LeftMemberDto,
  MemberDto,
} from '@nri/shared';

/** Тонкий шар над HTTP API складу гри й блокувань. */
@Injectable({ providedIn: 'root' })
export class MembersApi {
  private readonly http = inject(HttpClient);

  list(gameId: number): Observable<MemberDto[]> {
    return this.http.get<MemberDto[]>(`/api/games/${gameId}/members`);
  }

  /** Хто вийшов сам, із поясненням для майстра (лише майстру цієї гри). */
  left(gameId: number): Observable<LeftMemberDto[]> {
    return this.http.get<LeftMemberDto[]>(`/api/games/${gameId}/members/left`);
  }

  /** Вийти з гри (учасник): пояснення для майстра й, за бажанням, для адміністрації. */
  leave(gameId: number, input: LeaveGameInput): Observable<void> {
    return this.http.post<void>(`/api/games/${gameId}/leave`, input);
  }

  /** Призначити (`on`) чи зняти співмайстра (План 70). */
  setCoGm(gameId: number, publicId: string, on: boolean): Observable<void> {
    return this.http.post<void>(`/api/games/${gameId}/members/${publicId}/co-gm`, { on });
  }

  /** Майстер розповів новому гравцеві, що було раніше: підказку прибрано (План 69). */
  briefed(gameId: number, publicId: string): Observable<void> {
    return this.http.post<void>(`/api/games/${gameId}/members/${publicId}/briefed`, {});
  }

  /** Виключити учасника (може подати заявку знову). */
  kick(gameId: number, publicId: string): Observable<void> {
    return this.http.post<void>(`/api/games/${gameId}/members/${publicId}/kick`, {});
  }

  /** Забанити в цій грі (виключає й блокує нові заявки на гру). */
  ban(gameId: number, publicId: string): Observable<void> {
    return this.http.post<void>(`/api/games/${gameId}/members/${publicId}/ban`, {});
  }

  /** Заблоковані в грі (лише майстру цієї гри). */
  bans(gameId: number): Observable<GameBanDto[]> {
    return this.http.get<GameBanDto[]>(`/api/games/${gameId}/bans`);
  }

  /** Зняти блокування в грі (членства й заявок не повертає). */
  unban(gameId: number, publicId: string): Observable<void> {
    return this.http.delete<void>(`/api/games/${gameId}/bans/${publicId}`);
  }

  /** Власний список заблокованих. */
  blacklist(): Observable<BlacklistEntryDto[]> {
    return this.http.get<BlacklistEntryDto[]>('/api/me/blacklist');
  }

  /** Заблокувати людину: її заявки на мої ігри, її ігри в пошуку (спільні ігри лишаються). */
  addToBlacklist(publicId: string): Observable<BlacklistEntryDto> {
    return this.http.post<BlacklistEntryDto>(`/api/me/blacklist/${publicId}`, {});
  }

  removeFromBlacklist(publicId: string): Observable<void> {
    return this.http.delete<void>(`/api/me/blacklist/${publicId}`);
  }
}
