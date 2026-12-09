import { z } from 'zod';
import type { GameCardDto, GameGmDto, RestrictedGameDto } from './games.js';
import type { SeenState } from './views.js';

export const APPLICATION_STATUSES = [
  'pending',
  'approved',
  'rejected',
  'withdrawn',
  'cancelled',
  /** `pending` без рішення майстра понад `APPLICATION_EXPIRE_MS` (фоновий джоб). */
  'expired',
] as const;
export type ApplicationStatus = (typeof APPLICATION_STATUSES)[number];

/** Причина автоматичного скасування `pending`-заявки. */
export const APPLICATION_CANCEL_REASONS = [
  'age_rating',
  'game_cancelled',
  'game_finished',
  'banned',
] as const;
export type ApplicationCancelReason = (typeof APPLICATION_CANCEL_REASONS)[number];

/**
 * Стан членства, що з'явилось із заявки (`game_members.application_id`). Завершене адміністрацією
 * (`banned_by_admin`) чи видаленням акаунта — `left`: причина іншим не розкривається.
 */
export const APPLICATION_MEMBERSHIPS = ['active', 'left', 'kicked', 'banned'] as const;
export type ApplicationMembership = (typeof APPLICATION_MEMBERSHIPS)[number];

/** Відповідь майстра на обмеження гравця. */
export const CONSTRAINT_RESPONSES = ['accepted', 'partial', 'cannot_guarantee'] as const;
export type ConstraintResponse = (typeof CONSTRAINT_RESPONSES)[number];

export const APPLICATION_MESSAGE_MAX = 1000;
export const APPLICATION_ANSWER_MAX = 1000;
export const APPLICATION_CONSTRAINTS_MAX = 10;
export const APPLICATION_CONSTRAINT_MAX = 200;
export const CONSTRAINT_COMMENT_MAX = 500;

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
/** Повторна заявка на ту саму гру після власного відкликання — не раніше ніж через 10 хв. */
export const APPLICATION_WITHDRAW_COOLDOWN_MS = 10 * MIN;
/** Повторна заявка на ту саму гру після відхилення майстром — не раніше ніж через 1 год. */
export const APPLICATION_REJECT_COOLDOWN_MS = HOUR;
/** Відкликання заявки, поданої менш ніж 2 хв тому, майстра не турбує (див. сервіс). */
export const APPLICATION_QUICK_WITHDRAW_MS = 2 * MIN;
/** `pending` старше 3 днів — одне нагадування майстру. */
export const APPLICATION_PENDING_REMINDER_MS = 3 * DAY;
/** `pending` старше 14 днів — `expired`. */
export const APPLICATION_EXPIRE_MS = 14 * DAY;

/** `details` помилки 409 `APPLICATION_COOLDOWN`: коли можна подати нову заявку (ISO UTC). */
export interface ApplicationCooldownDetails {
  retryAt: string;
}

/** `details` помилки 409 `QUESTIONS_CHANGED`: чинні питання гри. */
export interface QuestionsChangedDetails {
  questions: string[];
}

/**
 * Тіло `POST /api/games/:id/applications`. Обов'язковість погодження й відповідей
 * залежить від гри — перевіряє сервіс (`WARNINGS_NOT_ACCEPTED`, `ANSWERS_REQUIRED`).
 */
export const applicationInputSchema = z
  .object({
    warningsAccepted: z.boolean(),
    answers: z.array(z.string().trim().max(APPLICATION_ANSWER_MAX)).max(10),
    /**
     * Питання, які бачив гравець (необов'язково; старий клієнт без нього — як раніше). Якщо вони
     * вже інші — 409 `QUESTIONS_CHANGED`.
     */
    questions: z.array(z.string().max(300)).max(10).optional(),
    message: z
      .string()
      .trim()
      .max(APPLICATION_MESSAGE_MAX)
      .nullish()
      .transform((s) => (s ? s : null)),
    constraints: z
      .array(z.string().trim().min(1).max(APPLICATION_CONSTRAINT_MAX))
      .max(APPLICATION_CONSTRAINTS_MAX)
      .default([]),
  })
  .strict();
export type ApplicationInput = z.input<typeof applicationInputSchema>;

/** Тіло `PUT /api/applications/:id/constraints/:constraintId`. */
export const constraintResponseInputSchema = z
  .object({
    response: z.enum(CONSTRAINT_RESPONSES),
    comment: z
      .string()
      .trim()
      .max(CONSTRAINT_COMMENT_MAX)
      .nullish()
      .transform((s) => (s ? s : null)),
  })
  .strict()
  .refine((v) => v.response !== 'partial' || v.comment !== null, {
    path: ['comment'],
    message: 'partial requires a comment',
  });
export type ConstraintResponseInput = z.input<typeof constraintResponseInputSchema>;

/** Де майстер блокує заявника: у грі цієї заявки чи в усіх своїх іграх (загальний список). */
export const APPLICATION_BAN_SCOPES = ['game', 'all'] as const;
export type ApplicationBanScope = (typeof APPLICATION_BAN_SCOPES)[number];

/** Тіло `POST /api/applications/:id/ban`. */
export const applicationBanInputSchema = z
  .object({ scope: z.enum(APPLICATION_BAN_SCOPES) })
  .strict();
export type ApplicationBanInput = z.input<typeof applicationBanInputSchema>;

/** Обмеження гравця з відповіддю майстра (`null` — ще не відповів). */
export interface ApplicationConstraintDto {
  id: string;
  text: string;
  response: ConstraintResponse | null;
  comment: string | null;
}

export interface ApplicationDto {
  id: number;
  gameId: number;
  status: ApplicationStatus;
  message: string | null;
  answers: string[];
  /**
   * Знімок питань на мить подання (відповіді — за індексами). `null` — заявка до появи знімка:
   * питання беруться з гри й могли змінитися.
   */
  questions: string[] | null;
  constraints: ApplicationConstraintDto[];
  cancelReason: ApplicationCancelReason | null;
  createdAt: string;
  decidedAt: string | null;
  /** `null` — членства з цієї заявки немає (не затверджена). */
  membership: ApplicationMembership | null;
}

/** Завершені заявки — історія, що росте: «Мої заявки» віддають її сторінками (План 77). */
export const FINISHED_APPLICATION_STATUSES = [
  'rejected',
  'withdrawn',
  'cancelled',
  'expired',
] as const satisfies readonly ApplicationStatus[];
export type FinishedApplicationStatus = (typeof FINISHED_APPLICATION_STATUSES)[number];

/** Сторінка завершених заявок одного статусу в «Моїх заявках». */
export const MY_APPLICATIONS_PAGE = 12;

/**
 * `GET /api/me/applications/overview`: живі заявки (`pending`, `approved`) — усі; завершені —
 * перша сторінка кожного статусу. `more[статус]` — курсор наступної сторінки, лише де ще є;
 * `totals[статус]` — скільки їх усього (для лічильників груп), лише для непорожніх.
 */
export interface MyApplicationsOverviewDto {
  items: MyApplicationDto[];
  more: Partial<Record<FinishedApplicationStatus, number>>;
  totals: Partial<Record<FinishedApplicationStatus, number>>;
}

/** `GET /api/me/applications/history?status=&before=`: наступна сторінка завершених. */
export interface MyApplicationsPageDto {
  items: MyApplicationDto[];
  nextCursor: number | null;
}

export const applicationsHistoryQuerySchema = z.object({
  status: z.enum(FINISHED_APPLICATION_STATUSES),
  before: z
    .string()
    .regex(/^[1-9]\d{0,15}$/)
    .transform(Number)
    .optional(),
});

/**
 * `GET /api/games/:id/applications/overview` (майстер): `pending` і `approved` — усі, розглянуті —
 * перша сторінка кожного статусу; `more` і `totals` — як у «Моїх заявках».
 */
export interface GameApplicationsOverviewDto {
  items: GameApplicationDto[];
  more: Partial<Record<FinishedApplicationStatus, number>>;
  totals: Partial<Record<FinishedApplicationStatus, number>>;
}

/** `GET /api/games/:id/applications/history?status=&before=`. */
export interface GameApplicationsPageDto {
  items: GameApplicationDto[];
  nextCursor: number | null;
}

/** `GET /api/me/applications`: картка гри — через ті самі вікові правила (`toCardView`). */
export interface MyApplicationDto extends ApplicationDto {
  game: GameCardDto | RestrictedGameDto;
  /** Стан перегляду заявки її автором. */
  seen: SeenState;
}

/** `GET /api/games/:id/applications` (майстер): вік заявника не розкривається. */
export interface GameApplicationDto extends ApplicationDto {
  applicant: GameGmDto;
  /** Заявка за запрошенням майстра. */
  invited?: true;
  /** Заявка за запрошенням «на заміну» (План 74). */
  replacement?: true;
  meetsAgeRating: boolean;
  /** Стан перегляду заявки майстром. */
  seen: SeenState;
}
