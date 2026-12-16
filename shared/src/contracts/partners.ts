import { z } from 'zod';
import { isoDate } from '../schemas/common.js';

/**
 * Партнери (План 82, основа B2B): бізнес, з яким є домовленість, і його «співпраці» — тип, строк,
 * стан. Веде лише адміністрація (адмін+); на сайті видно тільки «живу» співпрацю
 * (`isPartnershipLive`). Логотип і сайт — зовнішні https-посилання, як у спонсорів.
 * Контакт, нотатка й умови — лише для адмінки, у публічні відповіді не потрапляють.
 */
export const PARTNER_NAME_MAX = 80;
export const PARTNER_DESCRIPTION_MAX = 300;
export const PARTNER_CITY_MAX = 80;
/** Публічні контакти партнера (телефон, Telegram тощо) — План 92+. */
export const PARTNER_CONTACTS_MAX = 300;
export const PARTNER_CONTACT_MAX = 300;
export const PARTNER_NOTE_MAX = 2000;
export const PARTNER_URL_MAX = 512;
export const PARTNERSHIP_TERMS_MAX = 2000;
/** За скільки днів до кінця співпраці персонал отримує сповіщення. */
export const PARTNERSHIP_ENDING_NOTICE_DAYS = 7;

export const PARTNER_KINDS = ['club', 'venue', 'shop', 'publisher', 'event', 'other'] as const;
export type PartnerKind = (typeof PARTNER_KINDS)[number];

/**
 * Типи співпраці: `listing` — картка на сторінці «Партнери» (План 82); `shop_kit` — товари
 * крамниці в блоці «Що потрібно для гри» на сторінці гри (План 83); `club` — позначка клубу на
 * іграх його майстрів (План 84); `open_events` — відкриті ігротеки клубу (План 85); `venue` — заклад: дані й підтвердження столу (План 86); `poster` — події партнера в «Афіші» (План 88); `widget` — віджет розкладу на сайті партнера (План 89); `sponsor` — блок «Спонсор сайту» на пошуку ігор (План 90); `convention` — конвенти (План 91); `game_exchange` — обмін іграми з сайтом партнера (План 93). Кожен наступний B2B-план
 * додає свій тип сюди.
 */
export const PARTNERSHIP_TYPES = ['listing', 'shop_kit', 'club', 'open_events', 'venue', 'poster', 'widget', 'sponsor', 'convention', 'game_exchange'] as const;
export type PartnershipType = (typeof PARTNERSHIP_TYPES)[number];

export const PARTNERSHIP_STATUSES = ['draft', 'active', 'paused', 'ended'] as const;
export type PartnershipStatus = (typeof PARTNERSHIP_STATUSES)[number];

/**
 * Співпраця показується на сайті: увімкнена (`active`), уже почалась і ще не скінчилась.
 * `today` — дата `YYYY-MM-DD` за Києвом; `endsOn` — останній день показу включно.
 */
export function isPartnershipLive(
  p: { status: PartnershipStatus; startsOn: string; endsOn: string | null },
  today: string,
): boolean {
  return p.status === 'active' && p.startsOn <= today && (p.endsOn === null || p.endsOn >= today);
}

/** Партнер на публічній сторінці (`GET /api/partners`). */
export interface PartnerDto {
  id: number;
  name: string;
  kind: PartnerKind;
  city: string | null;
  description: string;
  logoUrl: string | null;
  websiteUrl: string | null;
  /** Публічні контакти (телефон, месенджер) — для зв'язку «в разі чого»; порожньо — немає. */
  contacts?: string;
  /** Адміністрація перевірила організацію (План 92): галочка «Перевірений партнер». */
  verified?: boolean;
  /** Клуб із живою співпрацею `club` (План 84): на сторінці — «Ігри клубу». */
  club?: true;
}

/** Співпраця в адмінці; `live` — показується на сайті просто зараз. */
export interface AdminPartnershipDto {
  id: number;
  partnerId: number;
  type: PartnershipType;
  status: PartnershipStatus;
  startsOn: string;
  endsOn: string | null;
  terms: string;
  live: boolean;
  createdAt: string;
  updatedAt: string;
}

/** Товар крамниці в адмінці (План 83): системи й переходи за 30 днів. */
export interface AdminPartnerItemDto {
  id: number;
  name: string;
  kind: PartnerItemKind;
  url: string;
  inStock: boolean;
  systemIds: number[];
  clicks30: number;
}

/** Партнер в адмінці (`GET /api/admin/partners`): з контактом, нотаткою й усіма співпрацями. */
export interface AdminPartnerDto extends PartnerDto {
  contact: string;
  note: string;
  partnerships: AdminPartnershipDto[];
  items: AdminPartnerItemDto[];
  /** Власник клубу на сайті (План 84); `null` — не призначено. */
  owner: { publicId: string; nickname: string | null } | null;
  /** Покази віджета за 30 днів (План 89); `null` — віджета немає. */
  widgetViews?: number | null;
  /** Покази й переходи блоку «Спонсор сайту» за 30 днів (План 90); `null` — не спонсор. */
  sponsorStats?: { views: number; clicks: number } | null;
  createdAt: string;
  updatedAt: string;
}

const emptyToNull = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? null : v);
const name = z.string().trim().min(1).max(PARTNER_NAME_MAX);
const httpsUrl = z.url({ protocol: /^https$/ }).max(PARTNER_URL_MAX);
const optionalUrl = z.preprocess(emptyToNull, httpsUrl.nullable());
const city = z.preprocess(emptyToNull, z.string().trim().max(PARTNER_CITY_MAX).nullable());
const description = z.string().trim().max(PARTNER_DESCRIPTION_MAX);
const contact = z.string().trim().max(PARTNER_CONTACT_MAX);
const note = z.string().trim().max(PARTNER_NOTE_MAX);
const terms = z.string().trim().max(PARTNERSHIP_TERMS_MAX);
const endsOn = z.preprocess(emptyToNull, isoDate.nullable());
/** Власник клубу: нікнейм або публічний id; порожньо — без власника. */
const owner = z.preprocess(emptyToNull, z.string().trim().min(1).max(64).nullable());

/** `POST /api/admin/partners`. */
export const adminPartnerCreateSchema = z
  .object({
    name,
    kind: z.enum(PARTNER_KINDS),
    city: city.default(null),
    description: description.default(''),
    logoUrl: optionalUrl.default(null),
    websiteUrl: optionalUrl.default(null),
    contact: contact.default(''),
    note: note.default(''),
    owner: owner.default(null),
  })
  .strict();
export type AdminPartnerCreateInput = z.input<typeof adminPartnerCreateSchema>;

/** `PATCH /api/admin/partners/:id`. */
export const adminPartnerPatchSchema = z
  .object({
    name: name.optional(),
    kind: z.enum(PARTNER_KINDS).optional(),
    city: city.optional(),
    description: description.optional(),
    logoUrl: optionalUrl.optional(),
    websiteUrl: optionalUrl.optional(),
    contact: contact.optional(),
    note: note.optional(),
    owner: owner.optional(),
    /** «Перевірений партнер» (План 92): адміністрація перевірила документи поза сайтом. */
    verified: z.boolean().optional(),
  })
  .strict()
  .refine((v) => Object.values(v).some((x) => x !== undefined), { message: 'empty patch' });
export type AdminPartnerPatchInput = z.input<typeof adminPartnerPatchSchema>;

const endsNotBeforeStart = (v: { startsOn?: string; endsOn?: string | null }) =>
  !v.startsOn || !v.endsOn || v.endsOn >= v.startsOn;
const RANGE_ISSUE = { message: 'endsOn before startsOn', path: ['endsOn'] };

/** `POST /api/admin/partners/:id/partnerships`: без `status` — чернетка. */
export const adminPartnershipCreateSchema = z
  .object({
    type: z.enum(PARTNERSHIP_TYPES),
    status: z.enum(PARTNERSHIP_STATUSES).default('draft'),
    startsOn: isoDate,
    endsOn: endsOn.default(null),
    terms: terms.default(''),
  })
  .strict()
  .refine(endsNotBeforeStart, RANGE_ISSUE);
export type AdminPartnershipCreateInput = z.input<typeof adminPartnershipCreateSchema>;

/**
 * `PATCH /api/admin/partnerships/:id`: тип не змінюється (інший тип — нова співпраця). Порядок
 * дат із наявними значеннями перевіряє сервер.
 */
export const adminPartnershipPatchSchema = z
  .object({
    status: z.enum(PARTNERSHIP_STATUSES).optional(),
    startsOn: isoDate.optional(),
    endsOn: endsOn.optional(),
    terms: terms.optional(),
  })
  .strict()
  .refine((v) => Object.values(v).some((x) => x !== undefined), { message: 'empty patch' })
  .refine(endsNotBeforeStart, RANGE_ISSUE);
export type AdminPartnershipPatchInput = z.input<typeof adminPartnershipPatchSchema>;

// ---- План 83: «Що потрібно для гри» ----

export const PARTNER_ITEM_NAME_MAX = 120;
/** Скільки систем можна прив'язати до одного товару. */
export const PARTNER_ITEM_SYSTEMS_MAX = 20;
export const PARTNER_ITEM_KINDS = ['rulebook', 'dice', 'set', 'other'] as const;
export type PartnerItemKind = (typeof PARTNER_ITEM_KINDS)[number];

const systemIds = z
  .array(z.number().int().positive())
  .min(1)
  .max(PARTNER_ITEM_SYSTEMS_MAX)
  .transform((ids) => [...new Set(ids)]);

/** `POST /api/admin/partners/:id/items`. */
export const adminPartnerItemCreateSchema = z
  .object({
    name: z.string().trim().min(1).max(PARTNER_ITEM_NAME_MAX),
    kind: z.enum(PARTNER_ITEM_KINDS),
    url: httpsUrl,
    inStock: z.boolean().default(true),
    systemIds,
  })
  .strict();
export type AdminPartnerItemCreateInput = z.input<typeof adminPartnerItemCreateSchema>;

/** `PATCH /api/admin/partner-items/:id`. */
export const adminPartnerItemPatchSchema = z
  .object({
    name: z.string().trim().min(1).max(PARTNER_ITEM_NAME_MAX).optional(),
    kind: z.enum(PARTNER_ITEM_KINDS).optional(),
    url: httpsUrl.optional(),
    inStock: z.boolean().optional(),
    systemIds: systemIds.optional(),
  })
  .strict()
  .refine((v) => Object.values(v).some((x) => x !== undefined), { message: 'empty patch' });
export type AdminPartnerItemPatchInput = z.input<typeof adminPartnerItemPatchSchema>;

/** Товар у блоці гри: посилання — лише через `/api/partner-items/:id/go` (лічильник). */
export interface ShopKitItemDto {
  id: number;
  name: string;
  kind: PartnerItemKind;
}

/** Крамниця в блоці гри. */
export interface ShopKitShopDto {
  partner: Pick<PartnerDto, 'id' | 'name' | 'city' | 'logoUrl'>;
  items: ShopKitItemDto[];
}

/**
 * `GET /api/games/:id/shop-kit`: `hidden` — майстер сховав блок (тоді `shops` порожні для всіх,
 * крім тих, хто може повернути — `canHide`).
 */
export interface ShopKitDto {
  hidden: boolean;
  canHide: boolean;
  shops: ShopKitShopDto[];
}

/** `PUT /api/games/:id/shop-kit`. */
export const shopKitVisibilitySchema = z.object({ hidden: z.boolean() }).strict();

// ---- План 84: клуби ----

/**
 * Технічна межа партнерських клубів гри (власник: «без обмежень» — лише щоб запит не був
 * безмежним).
 */
export const GAME_PARTNER_CLUBS_MAX = 100;
/**
 * `invited` — власник запросив; `requested` — майстер подав заявку (План 84, доповнення
 * власника); `accepted` — майстер клубу; `declined` — відмова чи прибраний.
 */
export const CLUB_GM_STATUSES = ['invited', 'requested', 'accepted', 'declined'] as const;
export type ClubGmStatus = (typeof CLUB_GM_STATUSES)[number];

/** Клуб коротко: для карток, сторінки гри, вибору у формі. */
export interface ClubRefDto {
  id: number;
  name: string;
}

/** Людина в списку клубу. */
export interface ClubPersonDto {
  publicId: string;
  nickname: string | null;
  avatarUrl: string | null;
}

/** `GET /api/clubs/mine` — клуб, яким людина володіє, з майстрами. */
export interface OwnedClubDto {
  club: ClubRefDto & { city: string | null; logoUrl: string | null };
  /** Жива співпраця `club`: позначки видно на сайті. */
  live: boolean;
  gms: { gm: ClubPersonDto; status: ClubGmStatus; invitedAt: string }[];
}

/** `GET /api/clubs/memberships` — запрошення й клуби, де людина майстер. */
export interface ClubMembershipDto {
  club: ClubRefDto & { city: string | null; logoUrl: string | null };
  owner: ClubPersonDto | null;
  status: Exclude<ClubGmStatus, 'declined'>;
  live: boolean;
}

/** `GET /api/clubs/live` — клуби з живою співпрацею: куди можна подати заявку майстром. */
export interface LiveClubDto {
  club: ClubRefDto & { city: string | null; logoUrl: string | null };
  /** Мій стан у клубі; немає — можна подати заявку. */
  myStatus?: ClubGmStatus;
  /** Я власник цього клубу. */
  mine?: true;
}

/** `POST /api/clubs/:id/gms`. */
export const clubInviteSchema = z.object({ nickname: z.string().trim().min(1).max(64) }).strict();

/** `PUT /api/games/:id/clubs`: основний клуб (`null` — поза клубом) і партнерські. */
export const gameClubsInputSchema = z
  .object({
    mainId: z.number().int().positive().nullable(),
    partnerIds: z
      .array(z.number().int().positive())
      .max(GAME_PARTNER_CLUBS_MAX)
      .transform((ids) => [...new Set(ids)]),
  })
  .strict()
  .refine((v) => v.mainId !== null || v.partnerIds.length === 0, {
    message: 'partner clubs need a main club',
    path: ['partnerIds'],
  })
  .refine((v) => v.mainId === null || !v.partnerIds.includes(v.mainId), {
    message: 'main club cannot also be a partner club',
    path: ['partnerIds'],
  });
export type GameClubsInput = z.input<typeof gameClubsInputSchema>;

/** `GET /api/games/:id/clubs` (майстер) і `GET /api/clubs/options`: що обрано й з чого обирати. */
export interface GameClubsDto {
  mainId: number | null;
  partnerIds: number[];
  /** Основний: клуби, де майстер підтверджений і співпраця жива; обрані раніше — теж. */
  options: ClubRefDto[];
  /** Партнерські: будь-які клуби з живою співпрацею (і обрані раніше). */
  partnerOptions: ClubRefDto[];
}

/** Клуби гри для показу (лише видимі за правилами Плану 84). */
export interface GameClubsViewDto {
  main: ClubRefDto | null;
  partners: ClubRefDto[];
}
