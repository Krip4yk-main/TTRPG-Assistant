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
}

/** `PATCH /api/me/default-view` → `MeDto`. */
export const updateDefaultViewSchema = z.object({ defaultView: z.enum(VIEW_MODES) }).strict();
export type UpdateDefaultViewInput = z.infer<typeof updateDefaultViewSchema>;

/**
 * `PATCH /api/me/timezone` → `MeDto`. Пояс акаунта визначає календар доступності (R5);
 * слоти календаря при зміні поясу не перераховуються — лишаються тим самим «настінним» часом.
 */
/**
 * Що робити з сесіями ігор, де людина майстер, при зміні поясу (План 66):
 * - `keep` — не переносити (як раніше): ні сесії, ні пояс ігор не змінюються;
 * - `wallclock` — та сама година за годинником: ігри переходять на новий пояс, майбутні сесії —
 *   о тій самій годині вже в новому поясі (реальний час зсувається, учасники отримують сповіщення);
 * - `moment` — той самий момент: сесії не рухаються, змінюється лише пояс ігор (правило розкладу
 *   рахується в новому поясі), без сповіщень.
 */
export const TIMEZONE_SESSION_MODES = ['keep', 'wallclock', 'moment'] as const;
export type TimezoneSessionMode = (typeof TIMEZONE_SESSION_MODES)[number];

/**
 * `PATCH /api/me/timezone`. `moveMarks` — перенести позначки календаря на ті самі реальні моменти
 * (інакше — лишаються «настінним» часом); `sessions` — див. `TIMEZONE_SESSION_MODES`. Обидва
 * необов'язкові й типово вимкнені (`false` / `keep`).
 */
export const changeTimezoneSchema = z
  .object({
    timezone: ianaTimezone,
    moveMarks: z.boolean().default(false),
    sessions: z.enum(TIMEZONE_SESSION_MODES).default('keep'),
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
