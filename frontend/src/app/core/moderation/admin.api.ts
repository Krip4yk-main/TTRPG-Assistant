import { HttpClient, HttpParams } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type { Observable } from 'rxjs';
import type {
  AdminPartnerCreateInput,
  AdminPartnerItemCreateInput,
  AdminPartnerItemPatchInput,
  AdminPartnerDto,
  AdminPartnerPatchInput,
  AdminPartnershipCreateInput,
  AdminPartnershipPatchInput,
  AdminAchievementDto,
  AdminCatalogSystemCreateInput,
  AdminCatalogSystemDto,
  AdminCatalogSystemPatchInput,
  AdminDeadGameDto,
  AdminPageDto,
  AdminRatingDto,
  AdminRatingFilter,
  AdminSponsorCreateInput,
  AdminSponsorDto,
  AdminSponsorPatchInput,
  AdminTextAlertDto,
  SponsorMoveDirection,
  AdminUserDto,
  AdminUserRoleFilter,
  AdminUserSort,
  AdminUserStateFilter,
  AdminUserTelegramFilter,
  AdminUsersPageDto,
  AppealDecisionInput,
  AppealDto,
  AssignableRole,
  ComplaintDto,
  ComplaintStatus,
  DeadGameKind,
  GameContentDto,
  GameContentPart,
  ModerationLogDto,
  OwnerTransferInput,
  SanctionAppealStatus,
  SanctionDto,
  SanctionInput,
  TextAlertAction,
  TrafficDays,
  TrafficDto,
  WeeklyDigestDto,
} from '@nri/shared';

/** Query без порожніх значень. */
function params(values: Record<string, string | number | null | undefined>): HttpParams {
  let p = new HttpParams();
  for (const [k, v] of Object.entries(values)) {
    if (v !== null && v !== undefined && v !== '') p = p.set(k, String(v));
  }
  return p;
}

/** Фільтри користувачів; порожній рядок — будь-що. */
export interface AdminUserFilters {
  q: string;
  role: AdminUserRoleFilter | '';
  state: AdminUserStateFilter | '';
  telegram: AdminUserTelegramFilter | '';
  sort: AdminUserSort;
}

/**
 * Розділ «Адмінка» (`/api/admin/*`, лише персонал; права — на бекенді: 403
 * `MODERATION_FORBIDDEN`). Списки — сторінками з курсором (`nextCursor` = null — кінець).
 */
@Injectable({ providedIn: 'root' })
export class AdminApi {
  private readonly http = inject(HttpClient);

  complaints(
    status: ComplaintStatus | null,
    cursor?: number | null,
  ): Observable<AdminPageDto<ComplaintDto>> {
    return this.http.get<AdminPageDto<ComplaintDto>>('/api/admin/complaints', {
      params: params({ status, cursor }),
    });
  }

  /** Дайджест тижня для каналу й соцмереж (адмін і власник). */
  digest(): Observable<WeeklyDigestDto> {
    return this.http.get<WeeklyDigestDto>('/api/admin/digest');
  }

  /** Звідки приходять люди (адмін і власник). */
  traffic(days: TrafficDays): Observable<TrafficDto> {
    return this.http.get<TrafficDto>('/api/admin/traffic', { params: params({ days }) });
  }

  /** Картинка дайджесту (PNG 1080×1350) для Instagram і Telegram. */
  digestImage(): Observable<Blob> {
    return this.http.get('/api/admin/digest/image.png', { responseType: 'blob' });
  }

  removeGameContent(id: number, part: GameContentPart, reason: string): Observable<GameContentDto> {
    return this.http.post<GameContentDto>(`/api/admin/games/${id}/content/remove`, {
      part,
      reason,
    });
  }

  restoreGameContent(id: number, part: GameContentPart): Observable<GameContentDto> {
    return this.http.post<GameContentDto>(`/api/admin/games/${id}/content/restore`, { part });
  }

  dismissComplaint(id: number, note?: string, reply?: string): Observable<ComplaintDto> {
    return this.http.post<ComplaintDto>(`/api/admin/complaints/${id}/dismiss`, { note, reply });
  }

  /** Відповідь скаржнику на вже розглянуту скаргу (План 63). */
  replyComplaint(id: number, reply: string): Observable<ComplaintDto> {
    return this.http.post<ComplaintDto>(`/api/admin/complaints/${id}/reply`, { reply });
  }

  actionComplaint(id: number, sanction: SanctionInput, reply?: string): Observable<ComplaintDto> {
    return this.http.post<ComplaintDto>(`/api/admin/complaints/${id}/action`, { sanction, reply });
  }

  users(filters: Partial<AdminUserFilters>, cursor?: number | null): Observable<AdminUsersPageDto> {
    return this.http.get<AdminUsersPageDto>('/api/admin/users', {
      params: params({ ...filters, cursor }),
    });
  }

  user(publicId: string): Observable<AdminUserDto> {
    return this.http.get<AdminUserDto>(`/api/admin/users/${encodeURIComponent(publicId)}`);
  }

  /** Наступна сторінка скарг на людину (картка користувача, План 77). */
  userComplaints(publicId: string, before: number): Observable<AdminPageDto<ComplaintDto>> {
    return this.http.get<AdminPageDto<ComplaintDto>>(
      `/api/admin/users/${encodeURIComponent(publicId)}/complaints`,
      { params: { before } },
    );
  }

  impose(publicId: string, input: SanctionInput): Observable<SanctionDto> {
    return this.http.post<SanctionDto>(
      `/api/admin/users/${encodeURIComponent(publicId)}/sanctions`,
      input,
    );
  }

  lift(sanctionId: number, note?: string): Observable<SanctionDto> {
    return this.http.post<SanctionDto>(`/api/admin/sanctions/${sanctionId}/lift`, { note });
  }

  setRole(publicId: string, role: AssignableRole): Observable<AdminUserDto> {
    return this.http.put<AdminUserDto>(`/api/admin/users/${encodeURIComponent(publicId)}/role`, {
      role,
    });
  }

  transferOwner(input: OwnerTransferInput): Observable<AdminUserDto> {
    return this.http.post<AdminUserDto>('/api/admin/owner/transfer', input);
  }

  appeals(
    status: SanctionAppealStatus | null,
    cursor?: number | null,
  ): Observable<AdminPageDto<AppealDto>> {
    return this.http.get<AdminPageDto<AppealDto>>('/api/admin/appeals', {
      params: params({ status, cursor }),
    });
  }

  decideAppeal(id: number, input: AppealDecisionInput): Observable<AppealDto> {
    return this.http.post<AppealDto>(`/api/admin/appeals/${id}/decide`, input);
  }

  textAlerts(
    state: 'open' | 'history',
    cursor?: number | null,
  ): Observable<AdminPageDto<AdminTextAlertDto>> {
    return this.http.get<AdminPageDto<AdminTextAlertDto>>('/api/admin/text-alerts', {
      params: params({ state, cursor }),
    });
  }

  decideTextAlert(id: number, action: TextAlertAction): Observable<AdminTextAlertDto> {
    return this.http.post<AdminTextAlertDto>(`/api/admin/text-alerts/${id}`, { action });
  }

  ratings(
    filter: AdminRatingFilter,
    cursor?: number | null,
  ): Observable<AdminPageDto<AdminRatingDto>> {
    return this.http.get<AdminPageDto<AdminRatingDto>>('/api/admin/ratings', {
      params: params({ filter, cursor }),
    });
  }

  hideRatingText(id: number, reason: string): Observable<AdminRatingDto> {
    return this.http.post<AdminRatingDto>(`/api/admin/ratings/${id}/hide-text`, { reason });
  }

  cancelRating(id: number, reason: string): Observable<AdminRatingDto> {
    return this.http.post<AdminRatingDto>(`/api/admin/ratings/${id}/cancel`, { reason });
  }

  log(cursor?: number | null): Observable<AdminPageDto<ModerationLogDto>> {
    return this.http.get<AdminPageDto<ModerationLogDto>>('/api/admin/log', {
      params: params({ cursor }),
    });
  }

  deadGames(
    kind: DeadGameKind,
    cursor?: number | null,
  ): Observable<AdminPageDto<AdminDeadGameDto>> {
    return this.http.get<AdminPageDto<AdminDeadGameDto>>('/api/admin/dead-games', {
      params: params({ kind, cursor }),
    });
  }

  closeDeadGame(id: number, reason?: string): Observable<AdminDeadGameDto> {
    return this.http.post<AdminDeadGameDto>(`/api/admin/dead-games/${id}/close`, { reason });
  }

  dismissDeadGame(id: number, kind: DeadGameKind, reason?: string): Observable<AdminDeadGameDto> {
    return this.http.post<AdminDeadGameDto>(`/api/admin/dead-games/${id}/dismiss`, {
      kind,
      reason,
    });
  }

  /** Каталог систем (адмін+): усі, зокрема вимкнені. */
  catalogSystems(): Observable<{ items: AdminCatalogSystemDto[] }> {
    return this.http.get<{ items: AdminCatalogSystemDto[] }>('/api/admin/catalog/systems');
  }

  createCatalogSystem(input: AdminCatalogSystemCreateInput): Observable<AdminCatalogSystemDto> {
    return this.http.post<AdminCatalogSystemDto>('/api/admin/catalog/systems', input);
  }

  updateCatalogSystem(
    id: number,
    patch: AdminCatalogSystemPatchInput,
  ): Observable<AdminCatalogSystemDto> {
    return this.http.patch<AdminCatalogSystemDto>(`/api/admin/catalog/systems/${id}`, patch);
  }

  /** Спонсори (адмін+): усі, зокрема чернетки, за порядком показу. */
  sponsors(): Observable<{ items: AdminSponsorDto[] }> {
    return this.http.get<{ items: AdminSponsorDto[] }>('/api/admin/sponsors');
  }

  createSponsor(input: AdminSponsorCreateInput): Observable<AdminSponsorDto> {
    return this.http.post<AdminSponsorDto>('/api/admin/sponsors', input);
  }

  /** Лише змінені поля: кожен `logoUrl` у тілі — перевірка картинки (ліміт 20 на годину). */
  updateSponsor(id: number, patch: AdminSponsorPatchInput): Observable<AdminSponsorDto> {
    return this.http.patch<AdminSponsorDto>(`/api/admin/sponsors/${id}`, patch);
  }

  /** На одну позицію; відповідь — увесь список після переміщення. */
  moveSponsor(
    id: number,
    direction: SponsorMoveDirection,
  ): Observable<{ items: AdminSponsorDto[] }> {
    return this.http.post<{ items: AdminSponsorDto[] }>(`/api/admin/sponsors/${id}/move`, {
      direction,
    });
  }

  publishSponsor(id: number): Observable<AdminSponsorDto> {
    return this.http.post<AdminSponsorDto>(`/api/admin/sponsors/${id}/publish`, {});
  }

  unpublishSponsor(id: number): Observable<AdminSponsorDto> {
    return this.http.post<AdminSponsorDto>(`/api/admin/sponsors/${id}/unpublish`, {});
  }

  deleteSponsor(id: number): Observable<void> {
    return this.http.delete<void>(`/api/admin/sponsors/${id}`);
  }

  /** Партнери (адмін+, План 82): усі, зі співпрацею й приватними полями. */
  partners(): Observable<{ items: AdminPartnerDto[] }> {
    return this.http.get<{ items: AdminPartnerDto[] }>('/api/admin/partners');
  }

  createPartner(input: AdminPartnerCreateInput): Observable<AdminPartnerDto> {
    return this.http.post<AdminPartnerDto>('/api/admin/partners', input);
  }

  /** Лише змінені поля: кожен новий `logoUrl` — перевірка картинки (ліміт 20 на годину). */
  updatePartner(id: number, patch: AdminPartnerPatchInput): Observable<AdminPartnerDto> {
    return this.http.patch<AdminPartnerDto>(`/api/admin/partners/${id}`, patch);
  }

  deletePartner(id: number): Observable<void> {
    return this.http.delete<void>(`/api/admin/partners/${id}`);
  }

  /** Відповідь співпраці — увесь партнер (зі свіжими позначками «показується зараз»). */
  createPartnership(
    partnerId: number,
    input: AdminPartnershipCreateInput,
  ): Observable<AdminPartnerDto> {
    return this.http.post<AdminPartnerDto>(`/api/admin/partners/${partnerId}/partnerships`, input);
  }

  updatePartnership(id: number, patch: AdminPartnershipPatchInput): Observable<AdminPartnerDto> {
    return this.http.patch<AdminPartnerDto>(`/api/admin/partnerships/${id}`, patch);
  }

  deletePartnership(id: number): Observable<AdminPartnerDto> {
    return this.http.delete<AdminPartnerDto>(`/api/admin/partnerships/${id}`);
  }

  /** Товари крамниці (План 83); відповідь — увесь партнер. */
  createPartnerItem(
    partnerId: number,
    input: AdminPartnerItemCreateInput,
  ): Observable<AdminPartnerDto> {
    return this.http.post<AdminPartnerDto>(`/api/admin/partners/${partnerId}/items`, input);
  }

  updatePartnerItem(id: number, patch: AdminPartnerItemPatchInput): Observable<AdminPartnerDto> {
    return this.http.patch<AdminPartnerDto>(`/api/admin/partner-items/${id}`, patch);
  }

  deletePartnerItem(id: number): Observable<AdminPartnerDto> {
    return this.http.delete<AdminPartnerDto>(`/api/admin/partner-items/${id}`);
  }

  /** Ачівки людини (з відкликаними). */
  achievements(publicId: string): Observable<AdminAchievementDto[]> {
    return this.http.get<AdminAchievementDto[]>(
      `/api/admin/users/${encodeURIComponent(publicId)}/achievements`,
    );
  }

  revokeAchievement(
    publicId: string,
    key: string,
    reason: string,
  ): Observable<AdminAchievementDto[]> {
    return this.http.post<AdminAchievementDto[]>(
      `/api/admin/users/${encodeURIComponent(publicId)}/achievements/${key}/revoke`,
      { reason },
    );
  }

  restoreAchievement(publicId: string, key: string): Observable<AdminAchievementDto[]> {
    return this.http.post<AdminAchievementDto[]>(
      `/api/admin/users/${encodeURIComponent(publicId)}/achievements/${key}/restore`,
      null,
    );
  }
}
