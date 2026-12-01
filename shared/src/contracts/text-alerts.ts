import { z } from 'zod';
import { ADMIN_PAGE_DEFAULT, ADMIN_PAGE_MAX, type ModerationUserRefDto } from './moderation.js';

/** Де знайдено підозрілий текст (План 37). */
export const TEXT_ALERT_SOURCES = ['nickname', 'profile', 'game', 'rating'] as const;
export type TextAlertSource = (typeof TEXT_ALERT_SOURCES)[number];

/** Публічні тексти гри, які перевіряє сервер (назви — як у полях вводу гри). */
export const GAME_TEXT_FIELDS = [
  'title',
  'description',
  'requirements',
  'applicationQuestions',
  'customWarnings',
  'lines',
  'veils',
] as const;
export type GameTextField = (typeof GAME_TEXT_FIELDS)[number];

/** Поле, що спрацювало: нік, опис профілю, запит «Шукаю гру», текст відгуку або поле гри. */
export type TextAlertField = 'nickname' | 'bio' | 'looking' | 'comment' | GameTextField;

/** `details` помилки `TEXT_LANGUAGE` (422): яке поле не пройшло перевірку. */
export interface TextLanguageDetails {
  field: Exclude<TextAlertField, 'nickname'>;
}

/** Стан тривоги для адміністрації. */
export const TEXT_ALERT_STATES = ['open', 'false_alarm', 'handled'] as const;
export type TextAlertState = (typeof TEXT_ALERT_STATES)[number];

/** Найдовший знімок тексту тривоги (символів). */
export const TEXT_ALERT_TEXT_MAX = 4000;

export type TextAlertCategory = 'erotic' | 'racist' | 'propaganda' | 'slur' | 'russian';

export interface TextAlertReason {
  category: TextAlertCategory;
  /** Фрагмент, що спрацював (лише персоналу). */
  match: string;
}

/** Гра тривоги (завжди опублікована: чернетки тривог не мають). */
export interface TextAlertGameDto {
  id: number;
  title: string;
}

/** Моє попередження (`GET /api/me/text-alerts`): без слів, що спрацювали. */
export interface MyTextAlertDto {
  id: number;
  source: TextAlertSource;
  field: TextAlertField;
  /** `language` — схоже на російську; `rules` — нік не відповідає правилам. */
  cause: 'language' | 'rules';
  /** Гра (для `game` і `rating`); інакше `null`. */
  game: TextAlertGameDto | null;
  text: string;
  createdAt: string;
}

/** Тривога для персоналу (`GET /api/admin/text-alerts`). */
export interface AdminTextAlertDto {
  id: number;
  source: TextAlertSource;
  field: TextAlertField;
  /** `null` — автора стерто чи видалено фізично. */
  author: ModerationUserRefDto | null;
  game: TextAlertGameDto | null;
  /**
   * Знімок тексту; порожній — після «Стерти назавжди» або якщо текст відгуку приховано модерацією
   * (нижче адміна; тоді й `reasons` порожні).
   */
  text: string;
  reasons: TextAlertReason[];
  /** Автора стерто назавжди: запис знеособлено, дій немає. */
  erased: boolean;
  /** Тривога про самого переглядача (лише в історії): діяти не можна. */
  own: boolean;
  /** Коли автор позначив «Хибна тривога». */
  userFalseAt: string | null;
  state: TextAlertState;
  decidedBy: ModerationUserRefDto | null;
  decidedAt: string | null;
  /** Коли текст змінили чи прибрали (тоді тривога в історії, дій немає); `null` — він на місці. */
  supersededAt: string | null;
  createdAt: string;
}

const emptyAsUndefined = (v: unknown) => (v === '' ? undefined : v);

/**
 * Query `GET /api/admin/text-alerts`: `open` — нерозглянуті (текст на місці, автор
 * активний і не переглядач), `history` — решта; новіші першими.
 */
export const textAlertsQuerySchema = z.object({
  state: z.preprocess(emptyAsUndefined, z.enum(['open', 'history']).default('open')),
  cursor: z.preprocess(emptyAsUndefined, z.coerce.number().int().positive().optional()),
  limit: z.coerce.number().int().min(1).max(ADMIN_PAGE_MAX).default(ADMIN_PAGE_DEFAULT),
});
export type TextAlertsQuery = z.input<typeof textAlertsQuerySchema>;

/** Тіло `POST /api/admin/text-alerts/:id`. `reopen` знімає позначку. */
export const TEXT_ALERT_ACTIONS = ['false_alarm', 'handled', 'reopen'] as const;
export type TextAlertAction = (typeof TEXT_ALERT_ACTIONS)[number];
export const textAlertActionSchema = z.object({ action: z.enum(TEXT_ALERT_ACTIONS) }).strict();
export type TextAlertActionInput = z.input<typeof textAlertActionSchema>;

/** Найдовший текст однієї перевірки `POST /api/text-check` (довший сайт обрізає). */
export const TEXT_CHECK_MAX = 20_000;

/** Тіло `POST /api/text-check`: особистий текст; нічого не зберігається. */
export const textCheckSchema = z.object({ text: z.string().max(TEXT_CHECK_MAX) }).strict();
export type TextCheckInput = z.input<typeof textCheckSchema>;

export interface TextCheckDto {
  suspect: boolean;
}
