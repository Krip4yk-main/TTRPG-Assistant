/**
 * Блок «Спонсор сайту» (План 90): партнер із живою співпрацею «Спонсор» — один блок на сторінці
 * пошуку ігор (кілька спонсорів — щодня інший). Покази й переходи — лише числа за день.
 */
export interface SponsorBlockItemDto {
  id: number;
  name: string;
  description: string;
  logoUrl: string | null;
  /** Є сайт — перехід через `/api/sponsor-block/:id/go` (лічильник). */
  hasWebsite: boolean;
}

/** `GET /api/sponsor-block` (публічно). */
export interface SponsorBlockDto {
  item: SponsorBlockItemDto | null;
}
