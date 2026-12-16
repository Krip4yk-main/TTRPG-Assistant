import { z } from 'zod';
import { limitsConsentSchema, type AcceptedLegalDoc } from '../legal.js';
import { ianaTimezone } from '../schemas/common.js';
import { APPLICATION_CONSTRAINT_MAX, APPLICATION_CONSTRAINTS_MAX } from './applications.js';
import type { ThemeId, UiPrefsDto } from './theme.js';
import { VIEW_MODES, type ViewMode } from './view-mode.js';

export type UserStatus = 'pending' | 'active' | 'deleted';
export type UserRole = 'owner' | 'admin' | 'moderator' | 'user';
export type IdentityProvider = 'telegram' | 'google' | 'discord' | 'dev';

export interface IdentityDto {
  provider: IdentityProvider;
  displayName: string | null;
}

/** Обране джерело аватара. `auto` — аватар провайдера, з яким створено акаунт (інакше будь-якого прив'язаного). */
export const AVATAR_SOURCES = ['auto', 'google', 'discord', 'telegram', 'custom', 'none'] as const;
export type AvatarSource = (typeof AVATAR_SOURCES)[number];
/** Провайдери, що дають аватар. */
export type AvatarProvider = 'google' | 'discord' | 'telegram';

/** Доступне джерело аватара (прив'язаний провайдер з аватаром) з URL для прев'ю. */
export interface AvatarOptionDto {
  source: AvatarProvider;
  previewUrl: string;
}

/** Відповідь `GET /api/me`. */
export interface MeDto {
  id: number;
  /** Незмінний публічний ідентифікатор (`/users/<publicId>`). */
  publicId: string;
  nickname: string | null;
  /** Ефективний аватар (за `avatarSource`). */
  avatarUrl: string | null;
  avatarSource: AvatarSource;
  customAvatarUrl: string | null;
  /** Прив'язані провайдери з аватаром — що можна обрати. */
  avatarOptions: AvatarOptionDto[];
  birthDate: string | null;
  role: UserRole;
  status: UserStatus;
  timezone: string;
  locale: string;
  identities: IdentityDto[];
  /** Ефективний дизайн сайту (збережений, якщо доступний ролі; інакше дефолтний). */
  uiTheme: ThemeId;
  /** Дизайни, доступні ролі користувача. */
  availableThemes: ThemeId[];
  /** Налаштування вигляду, що зберігаються в профілі (для всіх пристроїв). */
  uiPrefs: UiPrefsDto;
  /** Мої межі — приватні нотатки для підстановки в заявку; лише тут, нікому більше не показуються. */
  myLimits: string[];
  /**
   * Чинна згода на «Мої межі» (План 38). Без неї збережені раніше межі лишаються, але в заявку не
   * підставляються. Немає поля — старий бекенд.
   */
  limitsConsent?: boolean;
  /** Персонал ще не прийняв нерозголошення (немає — старий бекенд). */
  staffPending?: boolean;
  /** Чинні редакції, яких людина ще не прийняла (плашка); порожньо — усе прийнято. */
  legalPending?: AcceptedLegalDoc[];
  /** «Вид за замовчуванням»: з яким видом відкривається нова вкладка. */
  defaultView: ViewMode;
  /**
   * Людина хоч раз подавала скаргу чи відгук про сайт — у меню є «Мої звернення» (План 63).
   * Немає поля — старий бекенд.
   */
  hasRequests?: boolean;
  /** Людина володіє клубом або має клуб чи запрошення як майстер (План 84): «Мої клуби» в меню. */
  clubs?: true;
  /** Людина — власник чи координатор партнера (План 92): «Кабінет партнера» в меню. */
  partnerCabinet?: true;
}

/** `PATCH /api/me/default-view` → `MeDto`. */
export const updateDefaultViewSchema = z.object({ defaultView: z.enum(VIEW_MODES) }).strict();
export type UpdateDefaultViewInput = z.infer<typeof updateDefaultViewSchema>;

/**
 * `PATCH /api/me/timezone` → `MeDto`. Пояс акаунта визначає календар доступності (R5);
 * слоти календаря при зміні поясу не перераховуються — лишаються тим самим «настінним» часом.
 */
/**
 * `PATCH /api/me/timezone` (План 66). Типово (обидва `false`) реальний час нічого не змінюється —
 * усе лише показується за новим годинником: сесії лишаються на своїх моментах, позначки календаря
 * перераховуються на ті самі реальні моменти («вт 19:00–23:00 за Києвом» → «вт 18:00–22:00 за
 * Берліном»).
 * - `keepSessionsClock` — «Зберегти мій час для сесій»: ігри, які людина веде, переходять у новий
 *   пояс, сесії — о тій самій годині за годинником (реальний час зсувається, учасникам — сповіщення);
 * - `keepCalendarClock` — «Зберегти мій час для календаря»: позначки лишаються тим самим часом
 *   за годинником (їхній реальний час зсувається). Автоматичні позначки ігор — завжди реальний час.
 */
export const changeTimezoneSchema = z
  .object({
    timezone: ianaTimezone,
    keepSessionsClock: z.boolean().default(false),
    keepCalendarClock: z.boolean().default(false),
  })
  .strict();
export type ChangeTimezoneInput = z.input<typeof changeTimezoneSchema>;

/** `PUT /api/me/avatar` → `MeDto`. `customUrl` обов'язковий (https) лише для `custom`. */
export const updateAvatarSchema = z
  .object({
    source: z.enum(AVATAR_SOURCES),
    customUrl: z
      .url({ protocol: /^https$/ })
      .max(512)
      .optional(),
  })
  .strict()
  .refine((v) => (v.source === 'custom') === (v.customUrl !== undefined), {
    message: 'customUrl is required for custom source only',
    path: ['customUrl'],
  });
export type UpdateAvatarInput = z.infer<typeof updateAvatarSchema>;

/**
 * `PUT /api/me/limits` → `MeDto`. Приватні «Мої межі»: ті самі ліміти, що й `constraints` заявки;
 * дублікати прибираються. `consent` — редакція щойно даної згоди (`LEGAL_DOCS.limits`); непорожні
 * без чинної згоди → 422 `LIMITS_CONSENT_REQUIRED`. Порожні — відкликають її.
 */
export const updateMyLimitsSchema = z
  .object({
    limits: z
      .array(z.string().trim().min(1).max(APPLICATION_CONSTRAINT_MAX))
      .max(APPLICATION_CONSTRAINTS_MAX),
    consent: limitsConsentSchema.optional(),
  })
  .strict()
  .transform((v) => ({ ...v, limits: [...new Set(v.limits)] }));
export type UpdateMyLimitsInput = z.output<typeof updateMyLimitsSchema>;
