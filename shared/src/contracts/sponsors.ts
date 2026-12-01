import { z } from 'zod';

/**
 * Спонсори (План 24): публічний список `/sponsors/list` і керування в адмінці (адмін+).
 * Логотип і сайт — лише зовнішні https-посилання (логотип перевіряється як обкладинки й аватари).
 */
export const SPONSOR_NAME_MAX = 80;
export const SPONSOR_DESCRIPTION_MAX = 300;
export const SPONSOR_URL_MAX = 512;
export const SPONSOR_STATUSES = ['draft', 'published'] as const;
export type SponsorStatus = (typeof SPONSOR_STATUSES)[number];
export const SPONSOR_MOVE_DIRECTIONS = ['up', 'down'] as const;
export type SponsorMoveDirection = (typeof SPONSOR_MOVE_DIRECTIONS)[number];

/** Спонсор у публічному списку (`GET /api/sponsors`): лише опубліковані, за порядком. */
export interface SponsorDto {
  id: number;
  name: string;
  description: string;
  logoUrl: string;
  websiteUrl: string | null;
}

/** Спонсор в адмінці (`GET /api/admin/sponsors`): усі, зокрема чернетки. */
export interface AdminSponsorDto extends SponsorDto {
  sort: number;
  status: SponsorStatus;
  createdAt: string;
  updatedAt: string;
}

const name = z.string().trim().min(1).max(SPONSOR_NAME_MAX);
/** Порожній — картка лише з назвою й логотипом (без підпису «Реклама»). */
const description = z.string().trim().max(SPONSOR_DESCRIPTION_MAX);
const httpsUrl = z.url({ protocol: /^https$/ }).max(SPONSOR_URL_MAX);
/** Порожній рядок — «без сайту». */
const websiteUrl = z.preprocess((v) => (v === '' ? null : v), httpsUrl.nullable());
const sort = z.number().int().min(0).max(1_000_000);

/** `POST /api/admin/sponsors`: без `sort` — у кінець списку; без `status` — чернетка. */
export const adminSponsorCreateSchema = z
  .object({
    name,
    description,
    logoUrl: httpsUrl,
    websiteUrl: websiteUrl.default(null),
    sort: sort.optional(),
    status: z.enum(SPONSOR_STATUSES).default('draft'),
  })
  .strict();
export type AdminSponsorCreateInput = z.input<typeof adminSponsorCreateSchema>;

/** `PATCH /api/admin/sponsors/:id`: зміна полів і (чи) порядку; видимість — окремими діями. */
export const adminSponsorPatchSchema = z
  .object({
    name: name.optional(),
    description: description.optional(),
    logoUrl: httpsUrl.optional(),
    websiteUrl: websiteUrl.optional(),
    sort: sort.optional(),
  })
  .strict()
  .refine((v) => Object.values(v).some((x) => x !== undefined), { message: 'empty patch' });
export type AdminSponsorPatchInput = z.input<typeof adminSponsorPatchSchema>;

/** `POST /api/admin/sponsors/:id/move`: на одну позицію вгору чи вниз. */
export const adminSponsorMoveSchema = z
  .object({ direction: z.enum(SPONSOR_MOVE_DIRECTIONS) })
  .strict();
export type AdminSponsorMoveInput = z.input<typeof adminSponsorMoveSchema>;
