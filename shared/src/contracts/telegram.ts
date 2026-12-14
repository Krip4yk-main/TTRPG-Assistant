import { z } from 'zod';
import type { NotificationParams } from './notifications.js';
import { POLL_VOTE_VALUES, type PollVoteValue } from './polls.js';
import type { ThemeId } from './theme.js';

/**
 * Кнопка Telegram-сповіщення — структуровані дані; `callback_data` будує бот
 * (`a:<applicationId>:ok|no`, `r:<sessionId>:y|n`, `v:<optionId>:y|n|m`, ≤ 64 байт).
 * `vote` — відповідь на варіант голосування за час; `n` — номер варіанта (1…6) для підпису,
 * кнопки одного варіанта — окремий рядок клавіатури.
 */
export type TelegramButton =
  | { action: 'approve' | 'reject'; applicationId: number }
  | { action: 'rsvp'; sessionId: number; value: 'going' | 'not_going' }
  | { action: 'vote'; optionId: number; n: number; value: PollVoteValue }
  /** Запрошення на заміну (План 74): «Хочу» / «Ні, дякую» / «Більше не кликати». */
  | { action: 'replace'; inviteId: number; value: ReplaceAnswer }
  /** Автоматика відмітила сесію проведеною (План 80): «Не відбулася». */
  | { action: 'not_held'; sessionId: number };

/** Відповідь на запрошення «на заміну». */
export const REPLACE_ANSWERS = ['want', 'no', 'stop'] as const;
export type ReplaceAnswer = (typeof REPLACE_ANSWERS)[number];

/** Рядок `telegram_outbox`, виданий боту (`POST /api/internal/telegram/outbox/claim`). */
export interface TelegramOutboxItem {
  id: number;
  chatId: string;
  /** Тип сповіщення (`NotificationType`); текст — `notify.<kind>` у i18n бота. */
  kind: string;
  params: NotificationParams;
  buttons: TelegramButton[] | null;
  /** Скільки спроб уже було (видача рахується спробою). */
  attempts: number;
  /** IANA-пояс одержувача для дат у тексті; `null` — типовий (Europe/Kyiv). */
  timeZone: string | null;
  /**
   * Надіслати беззвучно (`disable_notification`): термінове повідомлення, поставлене в тихі
   * години одержувача.
   */
  silent: boolean;
  /** Дизайн одержувача в мить видачі — голос тексту; немає (старий бекенд) — спільний. */
  theme?: ThemeId;
}

export interface TelegramOutboxClaimResult {
  items: TelegramOutboxItem[];
}

export const TELEGRAM_OUTBOX_CLAIM_MAX = 50;

export const telegramOutboxClaimSchema = z
  .object({
    limit: z.number().int().min(1).max(TELEGRAM_OUTBOX_CLAIM_MAX).default(20),
  })
  .strict();

/** Тіло `POST /api/internal/telegram/outbox/:id/failed`. */
export const telegramOutboxFailedSchema = z
  .object({
    /** true — тимчасова помилка (мережа, 5xx, 429): повтор із затримкою; false — одразу `failed`. */
    retryable: z.boolean(),
    error: z.string().max(1000).optional(),
    /** Telegram 429 `retry_after`, секунди — мінімальна затримка повтору. */
    retryAfterSec: z.number().int().min(0).max(86_400).optional(),
    /**
     * Чат недосяжний (бот заблокований, акаунт видалено, chat not found): інші очікувані
     * повідомлення цього чату теж позначаються `failed`, щоб не стукати марно.
     */
    chatUnreachable: z.boolean().optional(),
    /** Номер спроби з видачі: звіт про видачу, яку вже замінила новіша, не діє. */
    attempt: z.number().int().min(1).optional(),
    /**
     * Telegram 429 (або решта пачки після нього): спроба не рахується — видачу, що її
     * зарахувала, відкочуємо (`attempts - 1`), повтор не раніше `retryAfterSec`.
     */
    rateLimited: z.boolean().optional(),
  })
  .strict();
export type TelegramOutboxFailedInput = z.input<typeof telegramOutboxFailedSchema>;

/** Дії з кнопок Telegram-сповіщень. */
export const TELEGRAM_ACTIONS = [
  'approve',
  'reject',
  'rsvp',
  'vote',
  'replace',
  'not_held',
] as const;
export type TelegramAction = (typeof TELEGRAM_ACTIONS)[number];

/** Тіло `POST /api/internal/telegram/action` (бот → бекенд). */
export const telegramActionSchema = z
  .object({
    telegramId: z.union([z.string().regex(/^\d{1,20}$/), z.number().int().positive()]),
    action: z.enum(TELEGRAM_ACTIONS),
    id: z.number().int().positive(),
    /** `rsvp` — going/not_going; `vote` — yes/no/maybe (id — варіант голосування). */
    value: z.enum(['going', 'not_going', ...POLL_VOTE_VALUES, ...REPLACE_ANSWERS]).optional(),
  })
  .strict()
  .refine(
    (b) =>
      b.action === 'rsvp'
        ? b.value === 'going' || b.value === 'not_going'
        : b.action === 'vote'
          ? (POLL_VOTE_VALUES as readonly string[]).includes(b.value ?? '')
          : b.action === 'replace'
            ? (REPLACE_ANSWERS as readonly string[]).includes(b.value ?? '')
            : b.value === undefined,
    { message: 'value must match the action', path: ['value'] },
  );
export type TelegramActionInput = z.input<typeof telegramActionSchema>;

/** Успішна відповідь `POST /api/internal/telegram/action`. */
export interface TelegramActionResult {
  ok: true;
  result:
    | 'approved'
    | 'rejected'
    | 'going'
    | 'not_going'
    | 'vote_yes'
    | 'vote_no'
    | 'vote_maybe'
    // Заміна (План 74): заявку подано / треба відповісти на сайті / відмова / більше не кликати / місце зайняте.
    | 'replace_applied'
    | 'replace_site'
    | 'replace_declined'
    | 'replace_stopped'
    | 'replace_taken'
    // «Не відбулася» (План 80): сесію скасовано.
    | 'not_held';
  /** Лише після `approved`, коли активних гравців більше за максимум гри (межі немає — лише факт). */
  overMax?: { count: number; max: number };
  /** Дизайн того, хто натиснув, — голос відповіді бота; немає — спільний. */
  theme?: ThemeId;
}

/** Тіло `POST /api/internal/telegram/inline-games`: текст, який набрали після імені бота. */
export const inlineGamesSchema = z
  .object({
    q: z.string().max(64).default(''),
    /** Мітка джерела в посиланнях: inline-режим чи команда /games. */
    source: z.enum(['tg_inline', 'tg_games']).default('tg_inline'),
  })
  .strict();
export type InlineGamesInput = z.input<typeof inlineGamesSchema>;

/**
 * Гра для inline-режиму бота (`@бот` у будь-якому чаті): готове оголошення, яке людина вставляє
 * в чат. Лише ігри, які бачить гість у пошуку, з вільними місцями.
 */
export interface InlineGameDto {
  id: number;
  /** Заголовок у списку результатів. */
  title: string;
  /** Підпис у списку: система, місце, коли. */
  description: string;
  /** Текст повідомлення, яке піде в чат (посилання — останнім рядком). */
  text: string;
  /** Посилання на гру з міткою джерела. */
  url: string;
  /** Мініатюра (https): обкладинка чи картка гри; немає — `null`. */
  thumbUrl: string | null;
}
