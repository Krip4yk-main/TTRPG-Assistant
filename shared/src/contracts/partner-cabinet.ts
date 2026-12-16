import { z } from 'zod';
import {
  PARTNER_CITY_MAX,
  PARTNER_CONTACTS_MAX,
  PARTNER_DESCRIPTION_MAX,
  type AdminPartnerItemDto,
  type PartnerKind,
  type PartnershipType,
} from './partners.js';

/**
 * Кабінет партнера (План 92): окрема сторінка для власників і координаторів партнерів (поруч із
 * «Моїми клубами», не замість). Профіль картки, товари крамниці, команда, посилання на розділи
 * діючих співпраць. Назву, вид і строки співпраці змінює лише адміністрація.
 */
export const PARTNER_TEAM_MAX = 5;

const emptyToNull = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? null : v);
const httpsUrl = z.preprocess(emptyToNull, z.url({ protocol: /^https$/ }).max(512).nullable());

/** `PUT /api/partner-cabinet/:id/profile` (власник чи координатор із правом на профіль). */
export const partnerProfileSchema = z
  .object({
    description: z.string().trim().max(PARTNER_DESCRIPTION_MAX),
    city: z.preprocess(emptyToNull, z.string().trim().max(PARTNER_CITY_MAX).nullable()),
    logoUrl: httpsUrl,
    websiteUrl: httpsUrl,
    /** Публічні контакти: телефон, Telegram, інше — видно на сторінках партнера. */
    /** Немає поля (стара вкладка) — контакти лишаються як були. */
    contacts: z.string().trim().max(PARTNER_CONTACTS_MAX).optional(),
  })
  .strict();
export type PartnerProfileInput = z.input<typeof partnerProfileSchema>;

/** `POST /api/partner-cabinet/:id/team` (власник): координатор за нікнеймом чи публічним id. */
export const partnerTeamAddSchema = z
  .object({
    handle: z.string().trim().min(1).max(64),
    canEditProfile: z.boolean().default(false),
  })
  .strict();

/** `PATCH /api/partner-cabinet/:id/team/:publicId` (власник). */
export const partnerTeamPatchSchema = z.object({ canEditProfile: z.boolean() }).strict();

export interface PartnerTeamMemberDto {
  publicId: string;
  nickname: string | null;
  canEditProfile: boolean;
}

export interface CabinetPartnerDto {
  id: number;
  name: string;
  kind: PartnerKind;
  city: string | null;
  description: string;
  logoUrl: string | null;
  websiteUrl: string | null;
  contacts: string;
  verified: boolean;
  role: 'owner' | 'coordinator';
  /** Може змінювати профіль і товари. */
  canEditProfile: boolean;
  /** Діючі зараз типи співпраці — які розділи показувати. */
  liveTypes: PartnershipType[];
  /** Команда — лише власнику; координатору порожньо. */
  team: PartnerTeamMemberDto[];
  /** Товари крамниці (якщо є чи діє «Що потрібно для гри»). */
  items: AdminPartnerItemDto[];
}

/** `GET /api/partner-cabinet`. */
export interface PartnerCabinetDto {
  items: CabinetPartnerDto[];
}
