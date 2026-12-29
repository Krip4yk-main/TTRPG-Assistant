import { z } from 'zod';
import type { SeenState } from './views.js';
import { startWindowMinutesSchema, windowEnd } from './games.js';
import type { OneOffCandidateDto, CommonTimesParticipantDto } from './scheduling.js';

export const SESSION_STATUSES = ['scheduled', 'done', 'cancelled'] as const;
export type SessionStatus = (typeof SESSION_STATUSES)[number];

/** `rule` — з правила розкладу гри, `manual` — додана вручну. */
export const SESSION_ORIGINS = ['rule', 'manual'] as const;
export type SessionOrigin = (typeof SESSION_ORIGINS)[number];

/** Сесії матеріалізуються на 4 тижні вперед (рішення власника). */
export const SESSION_WINDOW_DAYS = 28;

/** Список сесій гри: минулі — за стільки діб (незавершені — без межі часу). */
export const SESSIONS_PAST_DAYS = 30;
/** Скільки незавершених, старших за `SESSIONS_PAST_DAYS`, список віддає одразу (найновіші). */
export const SESSIONS_UNFINISHED_MAX = 50;
/**
 * Заголовок відповіді `GET /api/games/:id/sessions`: `1` — є раніші сесії
 * (`GET /api/games/:id/sessions/earlier`); без заголовка — немає.
 */
export const SESSIONS_EARLIER_HEADER = 'X-Sessions-Earlier';
export const EARLIER_SESSIONS_PAGE = 20;
export const EARLIER_SESSIONS_PAGE_MAX = 100;

/** Найбільший момент, який приймає `DATETIME` MySQL (кінець 9999 року), мс. */
const MAX_DATETIME_MS = 253_402_300_799_000;

/** Курсор сторінки раніших: усе, що йде після цієї сесії (новіші першими). */
export const earlierSessionsCursor = (s: { startsAt: string; id: number }): string =>
  `${Date.parse(s.startsAt)}_${s.id}`;

/** `GET /api/games/:id/sessions/earlier?cursor=&limit=`; `cursor` — `nextCursor` попередньої. */
export const earlierSessionsQuerySchema = z.object({
  // Порожній `cursor=` — як відсутній.
  cursor: z.preprocess(
    (v) => (v === '' ? undefined : v),
    z
      .string()
      .regex(/^\d{1,15}_\d{1,15}$/)
      .transform((s) => {
        const [ms, id] = s.split('_').map(Number) as [number, number];
        return { startsAtMs: ms, id };
      })
      .refine((c) => c.startsAtMs <= MAX_DATETIME_MS)
      .optional(),
  ),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(EARLIER_SESSIONS_PAGE_MAX)
    .default(EARLIER_SESSIONS_PAGE),
});

/** RSVP на майбутню сесію: «буду» / «не зможу». */
export const RSVP_STATUSES = ['going', 'not_going'] as const;
export type RsvpStatus = (typeof RSVP_STATUSES)[number];

/** Тіло `PUT /api/sessions/:id/rsvp`. */
export const rsvpInputSchema = z.object({ status: z.enum(RSVP_STATUSES) }).strict();
export type RsvpInput = z.input<typeof rsvpInputSchema>;

/** Зведення RSVP — лише майстру. `members` — усі активні учасники (`status: null` — не відповів). */
export interface SessionRsvpSummary {
  going: number;
  notGoing: number;
  members: { publicId: string; nickname: string; status: RsvpStatus | null }[];
}

export const SESSION_CANCEL_REASON_MAX = 300;
export const SESSION_SUMMARY_MAX = 10_000;
/** Скільки символів підсумку йде в сповіщення `session.summary` (далі — «…»). */
export const SESSION_SUMMARY_EXCERPT = 300;

/**
 * Початок підсумку для сповіщення: до `SESSION_SUMMARY_EXCERPT` символів (кодових точок — емодзі
 * не розрізаються), довший — обрізаний по межі слова, якщо вона недалеко, і з «…».
 */
export function summaryExcerpt(summary: string, max = SESSION_SUMMARY_EXCERPT): string {
  const text = summary.trim();
  const chars = [...text];
  if (chars.length <= max) return text;
  let cut = chars.slice(0, max).join('');
  const space = cut.search(/\s\S*$/);
  if (space > max * 0.7) cut = cut.slice(0, space);
  return `${cut.trimEnd()}…`;
}

const summaryText = z
  .string()
  .trim()
  .max(SESSION_SUMMARY_MAX)
  .nullish()
  .transform((s) => (s ? s : null));

const MINUTE_MS = 60_000;

const startsAt = z.iso
  .datetime({ offset: true })
  .refine((s) => new Date(s).getTime() % MINUTE_MS === 0, 'startsAt must be a whole minute')
  .transform((s) => new Date(s).toISOString());

const durationMinutes = z.number().int().min(30).max(720).multipleOf(30);

/**
 * Тіло `POST /api/sessions/:id/reschedule`. `startWindowMinutes` — вікно початку від `startsAt`
 * (`null` — точний час; без поля — лишається поточне). «Уточнити час» сесії з вікном —
 * перенесення на точний `startsAt` з `startWindowMinutes: null`.
 */
export const rescheduleSessionInputSchema = z
  .object({
    startsAt,
    durationMinutes: durationMinutes.optional(),
    startWindowMinutes: startWindowMinutesSchema.optional(),
  })
  .strict();
export type RescheduleSessionInput = z.input<typeof rescheduleSessionInputSchema>;

/** Скільки майбутніх сесій, доданих вручну, може мати одна гра водночас. */
export const MANUAL_SESSIONS_MAX = 50;

/**
 * Тіло `POST /api/games/:id/sessions`: майбутня сесія модуля чи кампанії поза розкладом.
 * `startWindowMinutes` — вікно початку від `startsAt`; без поля чи `null` — точний час.
 */
export const newSessionInputSchema = z
  .object({ startsAt, durationMinutes, startWindowMinutes: startWindowMinutesSchema.optional() })
  .strict();
export type NewSessionInput = z.input<typeof newSessionInputSchema>;

/** Найдовша сесія, хвилин (як у формі гри). */
export const SESSION_DURATION_MAX = 720;

/**
 * Тіло `POST /api/sessions/:id/extend`: продовжити сесію, що йде, на стільки хвилин (крок 30) —
 * разом зсувається й автозавершення. Разом сесія — не довша за `SESSION_DURATION_MAX`.
 */
export const extendSessionInputSchema = z
  .object({
    minutes: z
      .number()
      .int()
      .min(30)
      .max(SESSION_DURATION_MAX - 30)
      .multipleOf(30),
  })
  .strict();
export type ExtendSessionInput = z.input<typeof extendSessionInputSchema>;

/** Причини автоскасування (`cancelReason` — код, а не текст майстра). */
export const SYSTEM_CANCEL_REASONS = [
  'game_finished',
  'game_cancelled',
  'rule_changed',
  'campaign_paused',
  'not_held',
] as const;

/** Тіло `POST /api/sessions/:id/cancel`. Код системної причини — не текст: його не приймаємо. */
export const cancelSessionInputSchema = z
  .object({
    reason: z
      .string()
      .trim()
      .min(1)
      .max(SESSION_CANCEL_REASON_MAX)
      .refine((r) => !(SYSTEM_CANCEL_REASONS as readonly string[]).includes(r)),
  })
  .strict();
export type CancelSessionInput = z.input<typeof cancelSessionInputSchema>;

const attendanceOf = (max: number) =>
  z
    .array(z.object({ publicId: z.string().min(1).max(10), present: z.boolean() }).strict())
    .max(max)
    .refine((a) => new Set(a.map((x) => x.publicId)).size === a.length, 'duplicate publicId');

/** Тіло `POST /api/sessions/:id/finish`. */
export const finishSessionInputSchema = z
  .object({
    attendance: attendanceOf(50),
    summary: summaryText,
    /** Одразу надіслати підсумок учасникам (як `POST /api/sessions/:id/summary/send`). */
    sendSummary: z.boolean().optional(),
  })
  .strict();
export type FinishSessionInput = z.input<typeof finishSessionInputSchema>;

/** Найраніша дата минулої сесії, яку можна додати чи вказати. */
export const PAST_SESSION_MIN_DATE = '2000-01-01';
/** Скільки минулих сесій можна додати в одну гру вручну. */
export const PAST_SESSIONS_MAX = 500;

const pastStart = startsAt.refine(
  (s) => s >= `${PAST_SESSION_MIN_DATE}T00:00:00.000Z`,
  'startsAt is too far in the past',
);

/**
 * Історія без жорстких прив'язок (План 81): `PUT /api/sessions/:id/record` — виправити проведену
 * сесію (коли була, скільки тривала, хто був). Час — у минулому (інакше 422 `SESSION_NOT_PAST`).
 */
export const sessionRecordInputSchema = z
  // Усі, хто будь-коли був у грі, — їх буває значно більше, ніж місць.
  .object({ startsAt: pastStart, durationMinutes, attendance: attendanceOf(1000) })
  .strict();
export type SessionRecordInput = z.input<typeof sessionRecordInputSchema>;

/** `POST /api/games/:id/past-sessions` — додати сесію, яку зіграли поза сайтом. */
export const pastSessionInputSchema = sessionRecordInputSchema
  .extend({ summary: summaryText })
  .strict();
export type PastSessionInput = z.input<typeof pastSessionInputSchema>;

/** `GET /api/games/:id/session-people[?session=]` — кого можна відмітити; лише майстру. */
export interface SessionPeopleDto {
  people: {
    publicId: string;
    nickname: string | null;
    /** Зараз відмічено присутнім; для нової сесії — чи в грі тепер. */
    present: boolean;
    /** Уже не в грі (вийшов чи виключено), але міг бути на сесії. */
    left: boolean;
  }[];
}

/** Тіло `PUT /api/sessions/:id/summary` — підсумок проведеної сесії; порожній — прибрати. */
export const sessionSummaryInputSchema = z.object({ summary: summaryText }).strict();
export type SessionSummaryInput = z.input<typeof sessionSummaryInputSchema>;

export interface SessionDto {
  id: number;
  gameId: number;
  startsAt: string;
  durationMinutes: number;
  /**
   * Приблизний час: сесія почнеться між `startsAt` і `startsAt` + стільки хвилин; `null` —
   * точний час (див. `START_WINDOW_MIN`).
   */
  startWindowMinutes: number | null;
  status: SessionStatus;
  origin: SessionOrigin;
  rescheduled: boolean;
  cancelReason: string | null;
  /** Лише для майстра й активних учасників. */
  summary: string | null;
  /** Коли підсумок надіслано учасникам (один раз); `null` — ще ні. */
  summarySentAt: string | null;
  doneAt: string | null;
  /** Моя відповідь (активний учасник); для майстра й без відповіді — `null`. */
  myRsvp: RsvpStatus | null;
  /** Лише в DTO майстра (приватність учасників); іншим — `null`. */
  rsvpSummary: SessionRsvpSummary | null;
  /** Стан перегляду сесії глядачем (майстер чи активний учасник). */
  seen: SeenState;
  /**
   * X-Card увімкнена майстром у цій грі, а глядач — не майстер (DTO сесії бачать лише майстер
   * і активні учасники, тож це «глядач — учасник»). Чи зараз вікно (`xCardWindow`),
   * перевіряє клієнт за годинником.
   */
  xCard: boolean;
  /** Лише майстру: сесію провела автоматика (План 80), він її ще не підтвердив; інакше поля немає. */
  autoDone?: true;
  /** Сесію додав майстер як минулу, зіграну поза сайтом (План 81); інакше поля немає. */
  historyOnly?: true;
  /**
   * Запланована сесія з точним часом у грі з автоматикою (План 80): коли її буде позначено
   * проведеною (якщо прийде хоч хтось із гравців); інакше поля немає.
   */
  autoFinishAt?: string;
}

/** Раніші сесії гри: новіші першими; `nextCursor` — для `?cursor=`, `null` — кінець. */
export interface EarlierSessionsDto {
  items: SessionDto[];
  nextCursor: string | null;
}

/** X-Card можна підняти за стільки хвилин до початку сесії і стільки ж після її кінця. */
export const X_CARD_MARGIN_MINUTES = 30;
/** Ліміт X-Card: одне натискання на користувача на сесію за стільки секунд. */
export const X_CARD_COOLDOWN_SEC = 300;

/**
 * Вікно X-Card (`POST /api/sessions/:id/x-card`): від `startsAt − 30 хв` до кінця сесії
 * (`windowEnd` + тривалість) `+ 30 хв`, обидві межі включно.
 */
export function xCardWindow(s: {
  startsAt: Date;
  startWindowMinutes: number | null;
  durationMinutes: number;
}): { from: Date; to: Date } {
  const margin = X_CARD_MARGIN_MINUTES * 60_000;
  const end = windowEnd(s.startsAt, s.startWindowMinutes).getTime() + s.durationMinutes * 60_000;
  return { from: new Date(s.startsAt.getTime() - margin), to: new Date(end + margin) };
}

/**
 * `GET /api/sessions/:id/window-slots` (лише майстер гри, сесія `scheduled`): підказка, коли
 * саме почати сесію з приблизним часом. Для кожного 30-хв старту у вікні (від `startsAt` до
 * `startsAt` + `startWindowMinutes` включно, лише в майбутньому; без вікна — один старт)
 * — хто з учасників може на всю тривалість сесії, хто ні, про кого невідомо (той самий
 * підбір, що й у спільному часі). Нічого не змінює — уточнює час майстер перенесенням.
 */
export interface SessionWindowSlotsDto {
  sessionId: number;
  /** Початок вікна (ISO UTC). */
  startsAt: string;
  startWindowMinutes: number | null;
  timezone: string;
  durationMinutes: number;
  participants: CommonTimesParticipantDto[];
  noCalendars: boolean;
  /** У хронологічному порядку; `statuses` — у порядку `participants`. */
  slots: OneOffCandidateDto[];
}
