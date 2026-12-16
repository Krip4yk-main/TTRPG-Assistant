import { z } from 'zod';

/**
 * Публічні налаштування, які фронтенд бере з бекенду під час запуску (`GET /api/public-config`):
 * лише те, що й так видно на сторінці входу. Нічого про dev-вхід, версії чи адреси.
 */
export const publicConfigSchema = z.object({
  /** Ім'я Telegram-бота без `@` для Login Widget; `null` — вхід через Telegram вимкнено. */
  telegramBotUsername: z.string().min(1).nullable(),
  providers: z.object({
    telegram: z.boolean(),
    google: z.boolean(),
    discord: z.boolean(),
  }),
  /** Вхід через Telegram по OpenID (своя кнопка); немає чи `false` — віджет. */
  telegramOidc: z.boolean().optional(),
  /** Telegram-канал нових ігор налаштовано (немає — старий бекенд, вимкнено). */
  gamesChannelEnabled: z.boolean().optional(),
  /** Бекенд знає поле гри `unlisted`. */
  unlistedGames: z.boolean().optional(),
  /** Посилання на канал; `null` — вимкнено або посилання не задано. */
  gamesChannelUrl: z.string().min(1).nullable().optional(),
  /** Публічний email для звернень (План 38); `null` — не задано, немає — старий бекенд. */
  contactEmail: z.email().nullable().optional(),
  /** Є хоч один партнер із живою співпрацею (План 82): посилання «Партнери» в підвалі. */
  partners: z.boolean().optional(),
  /** Є клуб із живою співпрацею (План 84): «Мої клуби» в меню — щоб подати заявку майстром. */
  clubs: z.boolean().optional(),
  /** Є ігротека клубу з живою співпрацею (План 85): «Ігротеки» в підвалі. */
  events: z.boolean().optional(),
  /** Є заклад із живою співпрацею (План 86): розділ «Заклад» у формі офлайн-гри. */
  venues: z.boolean().optional(),
  /** Є «Афіша» з живою співпрацею (План 88): «Афіша» в підвалі. */
  poster: z.boolean().optional(),
  /** Є «Віджет» із живою співпрацею (План 89): кнопка «Віджет» на «Моїх клубах». */
  widgets: z.boolean().optional(),
  /** Є «Спонсор» із живою співпрацею (План 90): блок на пошуку й абзац у політиці. */
  sponsorBlock: z.boolean().optional(),
  /** Є «Конвент» із живою співпрацею (План 91): кнопка «Конвенти» на «Моїх клубах». */
  conventions: z.boolean().optional(),
  /** Є «Обмін іграми» з живою співпрацею (План 93): галочка у формі гри, блок у пошуку. */
  gameExchange: z.boolean().optional(),
  /** Є крамниця з живою співпрацею «Що потрібно для гри» (План 83). */
  shopKit: z.boolean().optional(),
  /** Реквізити власника; `null` — не задано, немає — старий бекенд. */
  owner: z
    .object({
      name: z.string().min(1).nullable(),
      address: z.string().min(1).nullable(),
      phone: z.string().min(1).nullable(),
    })
    .optional(),
});
export type PublicConfigDto = z.infer<typeof publicConfigSchema>;
