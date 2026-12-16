import { z } from 'zod';
import type { GameKind, GameTermField, PauseReason } from './games.js';
import type { PollCloseReason, PollKind } from './polls.js';
import type { ComplaintReason, GameContentPart, SanctionType } from './moderation.js';
import type { DiceSuspicionReason } from '../dice-rules.js';

/** Категорії сповіщень; Telegram вмикається/вимикається для кожної окремо. */
export const NOTIFICATION_CATEGORIES = [
  'applications',
  'members',
  'sessions',
  'reminders',
  'games',
  'ratings',
  'moderation',
  'schedule',
  'discovery',
  'achievements',
  // «Покликати на заміну» (План 74): лише за згодою — вимкнено за замовчуванням.
  'replacements',
] as const;
export type NotificationCategory = (typeof NOTIFICATION_CATEGORIES)[number];

/**
 * Категорії, які можна вимкнути й на сайті (не лише в Telegram, План 64): «Нагадування»,
 * «Оцінки», «Розклад» — голосування за час, нагадування про календар, пропозиції перенесення;
 * «Нові ігри» — зведення за збереженими фільтрами; «Ачівки». Сайт і Telegram незалежні: вимкнена на
 * сайті категорія не показується на сайті, але Telegram-копія йде, якщо там увімкнено; вимкнена
 * в обох — сповіщення не створюється взагалі.
 */
export const SITE_OPTIONAL_CATEGORIES = [
  'reminders',
  'ratings',
  'schedule',
  'discovery',
  'achievements',
  'replacements',
] as const;
export type SiteOptionalCategory = (typeof SITE_OPTIONAL_CATEGORIES)[number];

/**
 * Найважливіше — на сайті завжди (План 64): рішення щодо заявок, склад гри, сесії (перенесення,
 * скасування), зміни гри (зокрема умов — потрібна згода) і модерація. Вимкнути можна лише в Telegram.
 */
export const SITE_LOCKED_CATEGORIES: readonly NotificationCategory[] = [
  'applications',
  'members',
  'sessions',
  'games',
  'moderation',
];

/** Категорії, вимкнені за замовчуванням на сайті (і в Telegram): лише за явним бажанням. */
export const OFF_BY_DEFAULT_CATEGORIES: readonly NotificationCategory[] = [
  'discovery',
  // Заміна (План 74): запрошення приходять лише тим, хто сам увімкнув.
  'replacements',
];
/** Вимкнені за замовчуванням у Telegram: на сайті досить. */
export const TELEGRAM_OFF_BY_DEFAULT_CATEGORIES: readonly NotificationCategory[] = [
  ...OFF_BY_DEFAULT_CATEGORIES,
  'achievements',
];

/**
 * Типи сповіщень (`notifications.type`): доменні події, що когось сповіщають,
 * `session.reminder` (нагадування перед сесією, не з подій) і запрошення/нагадування оцінити
 * (`rating.*`: з подій завершення сесії/гри та виходу; `rating.deadline` — за 2 дні до кінця
 * вікна, не з подій). Модерація (не з подій): `complaint.resolved` — скаржнику, без подробиць;
 * `moderation.digest` — персоналу щоденне зведення нових скарг (`count`), апеляцій (`appeals`)
 * і тривог про тексти (`texts`); `sanction.imposed` /
 * `sanction.lifted` — покараному: тип (`sanctionType`), кінець (`endsAt`), причина (`reason`,
 * лише для накладення — її бачить сам покараний); `appeal.decided` — автору апеляції: тип
 * санкції, `accepted` і примітка (`reason`, необов'язкова). Детектор «мертвих» ігор (не з
 * подій, майстру): `game.stale_reminder` (давно не проводилась), `game.dead` (позначено
 * «мертвою»), `game.suspicious` (накладання сесій), `game.closed_by_admin`. Пауза кампейну:
 * `game.paused` (учасникам: `pauseReason`, `note`), `game.resumed` (учасникам: `startsAt` першої
 * сесії, `recruit` — оголошено донабір), `game.long_pause` (не з подій, майстру: кампейн на паузі
 * понад 90 днів), `game.no_next_session` (не з подій, майстру, `schedule`: у модуля чи кампанії
 * немає жодної майбутньої сесії, План 68), `game.new_member_briefing` (не з подій, майстру,
 * `members`: прийнято гравця в модуль чи кампанію, де вже була проведена сесія, — `actor`, План 69),
 * `member.co_gm` (не з подій, `members`: майстер зробив людину співмайстром гри, План 70). Зміна умов (План 33, не з подій): `game.terms_changed` — учасникам і авторам
 * заявок на розгляді (`applicant`), через 10 хв тиші після правок майстра (`changedFields` — лише
 * назви полів, без значень). Голосування за час (категорія `schedule`): `poll.created` (учасникам: `pollId`,
 * `pollKind`, `pollOptions`, дедлайн `closesAt`; у Telegram — кнопки відповіді), `poll.closed`
 * (майстру, коли закрилось само: `closeReason`, `startsAt` переможця або без нього). Розумне
 * перенесення (не з подій, `schedule`): `session.rsvp_declined` — майстру, що учасник(и)
 * поставили «не буду» на сесію (`sessionId`, `startsAt`, `actor` — перший, `absentees` — усі,
 * `count` — скільки ще крім першого; із затримкою й збиранням кількох в одне). Нагадування
 * про порожній календар (не з подій, `schedule`): `calendar.empty` — учаснику кампейну без
 * тижневих слотів, один раз (`gameId`/`gameTitle` — кампейн, з якого почалось). Імпорт iCal
 * (не з подій, `schedule`): `calendar.import_broken` — власнику посилання, один раз, коли
 * автооновлення зупинилось після кількох невдач поспіль (без параметрів). Строк заявок (не з
 * подій, `applications`, джоб `applications.housekeeping`): `application.pending_reminder` —
 * майстру, один раз, коли заявка 3 дні без рішення (`applicationId`, `actor` — заявник);
 * `application.expired` — заявнику, коли заявку 14 днів не розглянули. Підсумок сесії (не з
 * подій, `schedule`): `session.summary` — учасникам гри на час сесії, один раз (`sessionId`,
 * `startsAt`, `excerpt` — початок підсумку). Приблизний час (не з подій, `sessions`):
 * `session.time_unpinned` — майстру за 24 год до початку вікна, один раз на час сесії:
 * уточни точний час (`sessionId`, `startsAt`, `startWindowMinutes`). X-Card (не з подій,
 * `sessions`): `session.x_card` — майстру, коли хтось із гравців підняв X-Card (`sessionId`,
 * `startsAt`, назва гри); анонімно — без `actor` і без жодних даних про того, хто натиснув;
 * термінове: тихі години не затримують і звук не вимикають. Відгуки про сайт (не з
 * подій, `moderation`; на dev — звіти тестерів, на prod — відгуки користувачів): `tester.report` — власнику платформи на кожен новий звіт
 * (без параметрів); лише на сайті (`SITE_ONLY_TYPES`). Персонал без Telegram (не з подій,
 * `moderation`, План 20): `staff.telegram_required` — модератору/адміну/власнику без прив'язаного
 * Telegram, один раз назавжди: прив'язати Telegram (без параметрів, лише на сайті). Нові ігри (не
 * з подій, `discovery`): `search.digest` — щоденне зведення за збереженими фільтрами (`games`,
 * `more`). Ачівки (не з подій, `achievements`): `achievement.earned` — здобуті за один прохід
 * (`achievements` — ключі каталогу), `year.recap` — готові підсумки року (`year`).
 * `game.play_again` (не з подій) — майстер опублікував копію гри, яку людина хотіла зіграти ще
 * (`gameId` — нова гра, `actor` — майстер). `game.invited` (не з подій) — майстер (`actor`) запросив
 * людину зі списку «Шукають гру». `tour.reminder` (не з подій, лише на сайті) — навчання не
 * пройдено: відмова чи покинутий показ; раз назавжди. `account.erase_soon` — деактивований акаунт
 * ось-ось зітреться (`eraseAt`): єдине, що йде деактивованому. `complaint.urgent` — персоналу,
 * термінова скарга; `report.guest` — звернення без акаунта. `game.content_removed` /
 * `game.content_restored` — майстру: персонал прибрав чи повернув `part` (`reason`).
 * `game.dice_suspicious` (не з подій, лише на сайті) — адміну й власнику: кидки в грі схожі на
 * накрутку (`diceReason`, `count`); людині нічого не кажемо. Автоматика (План 80, не з подій,
 * `games`, майстру; не вимикаються — `UNMUTABLE_TYPES`): `game.auto_started` (`recruit` — набір
 * триває), `game.auto_finished` (ваншот) і `session.auto_done` (серія) з `sessionId` — для «Не
 * відбулася»; `game.auto_off` — автоматика вимкнулась: кілька сесій поспіль ніхто не озивався.
 * `partnership.ending` (План 82, не з подій, `moderation`) — адміну й власнику: співпраця з
 * партнером (`partnerName`) закінчується `endsOn`. Клуби (План 84, не з подій, `games`):
 * `club.gm_invited` — майстру: власник клубу (`actor`) запрошує його майстром клубу
 * `partnerName`; `club.gm_answered` — власнику: майстер (`actor`) прийняв (`accepted`) чи
 * відхилив запрошення; `club.gm_requested` — власнику: майстер (`actor`) просить прийняти його
 * в клуб; `club.request_answered` — майстру: власник прийняв (`accepted`) чи відхилив заявку.
 * `event.promoted` (План 85) — гравцю: у черзі на стіл ігротеки звільнилось місце, він записаний
 * (`gameTitle` — стіл, `partnerName` — ігротека, `startsAt` — початок); `event.cancelled` — запис
 * скасовано, бо власник скасував день, стіл чи ігротеку (ті самі поля). Заклади (План 86):
 * `venue.table_requested` — власнику закладу: майстер (`actor`) просить стіл під гру (`gameId`,
 * `gameTitle`, `partnerName`); `venue.table_answered` — майстру: заклад підтвердив (`accepted`)
 * чи відхилив стіл (`reason` — причина); `venue.table_released` — власнику: майстер прибрав
 * заклад із гри чи обрав інший (стіл, що був підтверджений чи запитаний, вільний). Конвенти
 * (План 91): `convention.promoted` — гравцю: у черзі на слот звільнилось місце (`gameTitle` —
 * слот, `partnerName` — конвент, `startsAt`, `conventionId`); `convention.cancelled` — слот
 * чи конвент скасовано, запис знято (ті самі поля). Кабінет партнера (План 92):
 * `partner.profile_updated` — адміністрації: партнер (`partnerName`) сам змінив свою картку. Текст — `notifications.<type>`.
 */
export const NOTIFICATION_TYPES = [
  'application.created',
  'application.withdrawn',
  'application.approved',
  'application.rejected',
  'application.cancelled_age',
  'application.cancelled_game',
  'application.pending_reminder',
  'application.expired',
  'member.left',
  'member.kicked',
  'member.banned',
  'session.rescheduled',
  'session.cancelled',
  'session.created',
  'session.reminder',
  'session.first_rsvp',
  'session.summary',
  'session.time_unpinned',
  'session.x_card',
  'game.started',
  'game.finished',
  'game.cancelled',
  'game.converted_to_campaign',
  'game.rule_changed',
  'game.stale_reminder',
  'game.dead',
  'game.suspicious',
  'game.closed_by_admin',
  'game.paused',
  'game.resumed',
  'game.long_pause',
  'game.no_next_session',
  'game.new_member_briefing',
  'member.co_gm',
  'game.terms_changed',
  'rating.session_open',
  'rating.final_open',
  'rating.member_left',
  'rating.deadline',
  'complaint.resolved',
  'complaint.replied',
  'tester.replied',
  'moderation.digest',
  'sanction.imposed',
  'sanction.lifted',
  'appeal.decided',
  'poll.created',
  'poll.closed',
  'session.rsvp_declined',
  'calendar.empty',
  'calendar.import_broken',
  'tester.report',
  'staff.telegram_required',
  'search.digest',
  'achievement.earned',
  'game.play_again',
  'year.recap',
  'game.invited',
  'tour.reminder',
  'account.erase_soon',
  'complaint.urgent',
  'report.guest',
  'game.content_removed',
  'game.content_restored',
  'game.dice_suspicious',
  'session.replacement_call',
  'game.auto_started',
  'game.auto_finished',
  'session.auto_done',
  'game.auto_off',
  'partnership.ending',
  'club.gm_invited',
  'club.gm_answered',
  'club.gm_requested',
  'club.request_answered',
  'event.promoted',
  'event.cancelled',
  'venue.table_requested',
  'venue.table_answered',
  'venue.table_released',
  'convention.promoted',
  'convention.cancelled',
  'partner.profile_updated',
] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

/** Типи лише для сайту: у Telegram не ставляться (службові сповіщення тестового сервера). */
export const SITE_ONLY_TYPES: readonly NotificationType[] = [
  'tester.report',
  'staff.telegram_required',
  'tour.reminder',
  'report.guest',
  'game.dice_suspicious',
];

/** Дозволені офсети нагадувань, хвилини до початку сесії: 15 хв, 1 год, 3 год, 24 год, 48 год. */
export const REMINDER_OFFSETS = [15, 60, 180, 1440, 2880] as const;
export type ReminderOffset = (typeof REMINDER_OFFSETS)[number];
export const DEFAULT_REMINDER_OFFSETS: ReminderOffset[] = [1440, 60];

export const NOTIFICATIONS_PAGE_MAX = 50;
export const NOTIFICATIONS_PAGE_DEFAULT = 20;

/** Хто виконав дію (публічні дані); `null` — система або видалений акаунт. */
export interface NotificationActor {
  publicId: string;
  nickname: string | null;
}

/**
 * Параметри для тексту й посилання — лише те, що отримувач і так може бачити.
 * Набір полів залежить від типу; відсутні поля не передаються.
 */
export interface NotificationParams {
  /** «Мої звернення» (План 63): скарга чи відгук про сайт, на які відповіли. */
  complaintId?: number;
  testerReportId?: number;
  /** `complaint.resolved`: адміністрація додала відповідь (текст — на «Моїх зверненнях»). */
  replied?: boolean;
  /** `session.first_rsvp`: у гри ще немає сесії з точним часом — «нагадайте майстру». */
  noTime?: boolean;
  gameId?: number;
  /** Назва гри на момент створення сповіщення. */
  gameTitle?: string | null;
  applicationId?: number;
  sessionId?: number;
  /** Початок сесії (ISO UTC); для перенесення — новий час; у `rating.deadline` сесійного набору — дата тієї сесії; у `game.cancelled` ваншота — коли гра мала бути. */
  startsAt?: string;
  /** Старий час перенесеної сесії (ISO UTC). */
  from?: string;
  /**
   * Вікно початку сесії, хв (`startsAt` … `startsAt` + стільки): приблизний час; немає чи
   * `null` — точний час. Для перенесення — нове вікно.
   */
  startWindowMinutes?: number | null;
  /** Вікно початку до перенесення (`from` … `from` + стільки); немає чи `null` — точний час. */
  fromWindowMinutes?: number | null;
  /** Причина скасування сесії (текст майстра) або код (`account_deleted`). */
  reason?: string | null;
  /** Жанр гри (slug) — для подяки після завершення (`thanks.<genreSlug>`). */
  genreSlug?: string | null;
  /** `session.replacement_call` (План 74): запрошення на заміну — для кнопок бота. */
  replacementInviteId?: number;
  /** Офсет нагадування, хвилини. */
  offsetMin?: number;
  /** Коли закривається вікно оцінювання (ISO UTC); немає — без дедлайну. */
  closesAt?: string;
  /** Кого запрошують оцінити (той, хто вийшов з гри). */
  ratee?: NotificationActor;
  /** Кількість нових скарг, видимих отримувачу (`moderation.digest`). */
  count?: number;
  /** Назва партнера (`partnership.ending`). */
  partnerName?: string;
  /** Партнер (заклад) — для посилання на його сторінку (План 86). */
  partnerId?: number;
  /** Конвент — для посилання на його сторінку (План 91). */
  conventionId?: number;
  /** Останній день співпраці, `YYYY-MM-DD` (`partnership.ending`). */
  endsOn?: string;
  /** Чому кидки підозрілі (`game.dice_suspicious`). */
  diceReason?: DiceSuspicionReason;
  /**
   * Кількість нерозглянутих апеляцій, видимих отримувачу (`moderation.digest`); у старих
   * зведеннях немає.
   */
  appeals?: number;
  /** Кількість відкритих тривог про тексти, видимих отримувачу (`moderation.digest`, План 37). */
  texts?: number;
  /** Тип санкції (`sanction.imposed` / `sanction.lifted`). */
  sanctionType?: SanctionType;
  /** Рішення по апеляції (`appeal.decided`): прийнято — санкцію знято. */
  accepted?: boolean;
  /** Кінець санкції (ISO UTC); `null` — назавжди (`sanction.imposed`). */
  endsAt?: string | null;
  /**
   * Постійний бан (`sanction.imposed`, відмова в `appeal.decided`): не раніше від коли дані акаунта
   * буде стерто (ISO UTC). Таке повідомлення йде в Telegram попри вимкнену категорію.
   */
  wipeAt?: string;
  /** Нагадування про чинний бан (`sanction.imposed`): попередження про `wipeAt` раніше не було. */
  reminder?: boolean;
  /** Причина паузи кампейну (`game.paused`). */
  pauseReason?: PauseReason;
  /** Пояснення майстра до паузи (`game.paused`); `null` — без пояснення. */
  note?: string | null;
  /** Що змінилось в умовах гри (`game.terms_changed`): лише назви полів, значень тут немає. */
  changedFields?: GameTermField[];
  /** `game.terms_changed` автору заявки на розгляді, а не учаснику. */
  applicant?: boolean;
  /** Відновлення з донабором (`game.resumed`). */
  recruit?: boolean;
  /**
   * `calendar.empty`: у користувача підключено імпорт iCal, але немає тижневих слотів —
   * текст пропонує додати звичні години гри (імпорт знає лише зайнятість).
   */
  hasImport?: boolean;
  /** Голосування за час (`poll.*`). */
  pollId?: number;
  pollKind?: PollKind;
  /** Варіанти голосування (`poll.created`) — для тексту в Telegram. */
  pollOptions?: NotificationPollOption[];
  /** Хто з учасників не зможе прийти (`session.rsvp_declined`), у порядку відповіді. */
  absentees?: NotificationActor[];
  /** Нові ігри (`search.digest`), новіші першими, до `SEARCH_DIGEST_GAMES_MAX`. */
  games?: { id: number; title: string }[];
  /** Знайшлося більше, ніж у `games`. */
  more?: boolean;
  /** Здобуті ачівки (`achievement.earned`): ключі каталогу, раніші першими. */
  achievements?: string[];
  /** Коли деактивований акаунт буде стерто (`account.erase_soon`, ISO UTC). */
  eraseAt?: string;
  /** Новий тип гри (`game.converted_to_campaign`): без поля — кампанія. */
  gameKind?: GameKind;
  /** Частина гри, яку прибрано чи повернуто (`game.content_*`). */
  part?: GameContentPart;
  /** Причина термінової скарги (`complaint.urgent`). */
  complaintReason?: ComplaintReason;
  /** `complaint.urgent` — звернення без акаунта. */
  guest?: true;
  /** Рік підсумків (`year.recap`). */
  year?: number;
  /** Перші ачівки людини (`achievement.earned`) — за все зігране раніше. */
  firstAchievements?: true;
  /** Початок підсумку сесії з «…», якщо обрізано (`session.summary`). */
  excerpt?: string;
  /** Чому закрилось голосування (`poll.closed`). */
  closeReason?: PollCloseReason;
  actor?: NotificationActor | null;
}

/**
 * Варіант голосування в сповіщенні: id (для Telegram-кнопок), номер 1…6 і час (ISO UTC; для
 * `regular` — перша сесія).
 */
export interface NotificationPollOption {
  id: number;
  n: number;
  startsAt: string;
}

/** Сповіщення (`GET /api/me/notifications`). */
export interface NotificationDto {
  id: number;
  type: NotificationType;
  category: NotificationCategory;
  params: NotificationParams;
  /** Маршрут фронтенду, куди веде сповіщення. */
  link: string;
  createdAt: string;
  readAt: string | null;
}

/** Сторінка сповіщень: новіші першими; `nextCursor` — для `?cursor=`, `null` — кінець. */
export interface NotificationsPage {
  items: NotificationDto[];
  nextCursor: number | null;
}

/** `GET /api/me/notifications/unread-count`. */
export interface UnreadCountDto {
  count: number;
}

/** Query `GET /api/me/notifications`. */
export const notificationsQuerySchema = z.object({
  // Порожній `cursor=` — як відсутній.
  cursor: z.preprocess(
    (v) => (v === '' ? undefined : v),
    z.coerce.number().int().positive().optional(),
  ),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(NOTIFICATIONS_PAGE_MAX)
    .default(NOTIFICATIONS_PAGE_DEFAULT),
});

const telegramPrefsShape = Object.fromEntries(
  NOTIFICATION_CATEGORIES.map((c) => [c, z.boolean()]),
) as Record<NotificationCategory, z.ZodBoolean>;

const sitePrefsShape = Object.fromEntries(
  SITE_OPTIONAL_CATEGORIES.map((c) => [c, z.boolean()]),
) as Record<SiteOptionalCategory, z.ZodBoolean>;

/** Час тихих годин — `HH:mm` з кроком 30 хв: 00:00, 00:30 … 23:30. */
export const QUIET_HOURS_TIMES: readonly string[] = Array.from(
  { length: 48 },
  (_, i) => `${String(Math.floor(i / 2)).padStart(2, '0')}:${i % 2 ? '30' : '00'}`,
);

/**
 * Тихі години Telegram у поясі користувача (`users.timezone`): повідомлення, поставлене в цей
 * час, надходить у кінці інтервалу; термінові (сесія ≤ 2 год) — одразу, але без звуку.
 * `start > end` — інтервал через північ (23:00–08:00). Сповіщень на сайті не стосується.
 */
export const quietHoursSchema = z
  .object({
    enabled: z.boolean(),
    start: z.string().refine((t) => QUIET_HOURS_TIMES.includes(t)),
    end: z.string().refine((t) => QUIET_HOURS_TIMES.includes(t)),
  })
  .strict()
  .refine((q) => q.start !== q.end, { path: ['end'] });
export type QuietHours = z.infer<typeof quietHoursSchema>;

export const defaultQuietHours = (): QuietHours => ({
  enabled: true,
  start: '23:00',
  end: '08:00',
});

/**
 * Тіло `PUT /api/me/notification-prefs` — повна заміна налаштувань. `site` (і ключі `discovery`,
 * `achievements` у ньому), `quietHours` (і ключі `schedule`, `discovery`, `achievements` у
 * `telegram`) можна не передавати — тоді лишається збережене значення (сумісність зі старими
 * клієнтами).
 */
export const notificationPrefsInputSchema = z
  .object({
    telegram: z
      .object({
        ...telegramPrefsShape,
        schedule: z.boolean().optional(),
        discovery: z.boolean().optional(),
        achievements: z.boolean().optional(),
        replacements: z.boolean().optional(),
      })
      .strict(),
    site: z
      .object({
        ...sitePrefsShape,
        reminders: z.boolean().optional(),
        ratings: z.boolean().optional(),
        discovery: z.boolean().optional(),
        achievements: z.boolean().optional(),
        replacements: z.boolean().optional(),
      })
      .strict()
      .optional(),
    quietHours: quietHoursSchema.optional(),
    /** Порожній список — нагадування вимкнено; дублікати прибираються. */
    reminderOffsets: z
      .array(z.union(REMINDER_OFFSETS.map((o) => z.literal(o))))
      .max(REMINDER_OFFSETS.length)
      .transform((a) => [...new Set(a)].sort((x, y) => y - x)),
  })
  .strict();
export type NotificationPrefsInput = z.input<typeof notificationPrefsInputSchema>;

/** `GET/PUT /api/me/notification-prefs`. */
export interface NotificationPrefsDto {
  telegram: Record<NotificationCategory, boolean>;
  /** Сповіщення на сайті для категорій, які можна вимкнути (`SITE_OPTIONAL_CATEGORIES`). */
  site: Record<SiteOptionalCategory, boolean>;
  /** За спаданням (раніше нагадування — першим). */
  reminderOffsets: ReminderOffset[];
  /** Тихі години Telegram (див. `quietHoursSchema`). */
  quietHours: QuietHours;
}

const onByDefault = (c: NotificationCategory): boolean => !OFF_BY_DEFAULT_CATEGORIES.includes(c);
const telegramByDefault = (c: NotificationCategory): boolean =>
  !TELEGRAM_OFF_BY_DEFAULT_CATEGORIES.includes(c);

export const defaultNotificationPrefs = (): NotificationPrefsDto => ({
  telegram: Object.fromEntries(
    NOTIFICATION_CATEGORIES.map((c) => [c, telegramByDefault(c)]),
  ) as Record<NotificationCategory, boolean>,
  site: Object.fromEntries(SITE_OPTIONAL_CATEGORIES.map((c) => [c, onByDefault(c)])) as Record<
    SiteOptionalCategory,
    boolean
  >,
  reminderOffsets: [...DEFAULT_REMINDER_OFFSETS],
  quietHours: defaultQuietHours(),
});

/** Подія сокета: нове сповіщення (лише id — дані беруться через API). */
export const NOTIFICATION_NEW_EVENT = 'notification.new';

/** Маршрут фронтенду для сповіщення (без домену). */
export function notificationLink(type: NotificationType, p: NotificationParams): string {
  // Модерація — без гри: черга скарг персоналу; «скаргу розглянуто» — без подробиць.
  // Лише апеляції (чи лише тривоги про тексти) — одразу до них.
  if (type === 'moderation.digest') {
    if (!p.count && p.appeals) return '/admin/appeals';
    return !p.count && p.texts ? '/admin/texts' : '/admin/complaints';
  }
  // Розгляд і відповіді на звернення — на «Мої звернення», до самого звернення.
  if (type === 'complaint.resolved' || type === 'complaint.replied') {
    return p.complaintId ? `/my-requests?complaint=${p.complaintId}` : '/my-requests';
  }
  if (type === 'tester.replied') {
    return p.testerReportId ? `/my-requests?report=${p.testerReportId}` : '/my-requests';
  }
  if (type === 'achievement.earned') return '/achievements';
  if (type === 'game.invited') return p.gameId ? `/games/${p.gameId}` : '/looking';
  if (type === 'year.recap') return p.year ? `/chronicle?year=${p.year}` : '/chronicle';
  if (type === 'tester.report') return '/admin/tester-reports';
  // Персонал без Telegram — до налаштувань акаунта (там прив'язується Telegram).
  if (type === 'staff.telegram_required') return '/account';
  if (type === 'tour.reminder') return '/account#tour';
  if (type === 'account.erase_soon') return '/login';
  if (type === 'report.guest') return '/admin/reports';
  if (type === 'game.dice_suspicious') return p.gameId ? `/games/${p.gameId}` : '/admin';
  if (type === 'partnership.ending' || type === 'partner.profile_updated') return '/admin/partners';
  if (type.startsWith('club.')) return '/my-clubs';
  if (type === 'event.promoted' || type === 'event.cancelled') return '/events';
  if (type === 'convention.promoted' || type === 'convention.cancelled') {
    return p.conventionId ? `/conventions/${p.conventionId}` : '/poster';
  }
  if (type === 'venue.table_requested' || type === 'venue.table_released') {
    return p.partnerId ? `/my-clubs/${p.partnerId}/venue` : '/my-clubs';
  }
  if (type === 'venue.table_answered') return p.gameId ? `/games/${p.gameId}` : '/my-games';
  if (type === 'complaint.urgent') return p.guest ? '/admin/reports' : '/admin/complaints';
  // Санкції — сторінка «Обмеження акаунта» (фронтенд, Task 5).
  if (type === 'sanction.imposed' || type === 'sanction.lifted' || type === 'appeal.decided') {
    return '/my-sanctions';
  }
  // Позначки детектора «мертвих» ігор — до «Моїх ігор» майстра: там пояснення й дії «Все ок» / «Закрити».
  // `view` — вид сторінки, спільної для обох видів (сайт перемикає вид; старий сайт не зважає).
  if (type === 'game.stale_reminder' || type === 'game.dead' || type === 'game.suspicious') {
    return '/my-games?view=gm';
  }
  // Нагадування про календар — до редактора доступності.
  if (type === 'calendar.empty' || type === 'calendar.import_broken') return '/calendar';
  // Одна нова гра — одразу до неї, кілька — до пошуку (вид гравця), новіші першими.
  if (type === 'search.digest') {
    const [first, ...rest] = p.games ?? [];
    return first && rest.length === 0 && !p.more
      ? `/games/${first.id}`
      : '/?sort=newest&view=player';
  }
  if (p.gameId === undefined) return '/';
  switch (type) {
    case 'poll.created':
    case 'poll.closed':
      return p.pollId !== undefined ? `/games/${p.gameId}?poll=${p.pollId}` : `/games/${p.gameId}`;
    case 'session.rsvp_declined':
    case 'session.time_unpinned':
    case 'session.x_card':
    case 'session.auto_done':
    case 'game.auto_finished':
      return p.sessionId !== undefined
        ? `/games/${p.gameId}?session=${p.sessionId}`
        : `/games/${p.gameId}`;
    case 'rating.session_open':
    case 'rating.final_open':
    case 'rating.member_left':
    case 'rating.deadline':
      return p.sessionId !== undefined
        ? `/games/${p.gameId}/rate?session=${p.sessionId}`
        : `/games/${p.gameId}/rate`;
    case 'application.created':
    case 'application.withdrawn':
    case 'application.pending_reminder':
      return `/games/${p.gameId}/applications`;
    case 'application.rejected':
    case 'application.expired':
    case 'application.cancelled_age':
    case 'application.cancelled_game':
      return '/my-applications';
    default:
      return `/games/${p.gameId}`;
  }
}
