import { z } from 'zod';

/** Що зробити з дописом гри в Telegram-каналі (План 34). */
export const CHANNEL_POST_ACTIONS = ['send', 'edit', 'delete'] as const;
export type ChannelPostAction = (typeof CHANNEL_POST_ACTIONS)[number];

const CHANNEL_CLAIM_MAX = 10;

/** Завдання боту (`POST /api/internal/telegram/channel/claim`). Текст — простий, без `parse_mode`. */
/** Допис із гіперпосиланням замість видимої адреси: позиція — у кодових одиницях UTF-16. */
export interface ChannelLinkedText {
  text: string;
  offset: number;
  length: number;
  url: string;
}

export interface ChannelPostItem {
  gameId: number;
  chatId: string;
  action: ChannelPostAction;
  /** Допис, який редагувати чи видалити; `null` — лише для `send`. */
  messageId: number | null;
  /** Текст допису; для `delete` — яким його замінити, якщо видалити не вдалося. */
  text: string;
  /** Той самий допис із гіперпосиланням; немає — надсилати `text` (у ньому видима адреса). */
  linked?: ChannelLinkedText;
  /**
   * Вигляд допису: `photo` — картинка з підписом (`text` — підпис), `text` — простий текст. Для
   * `send` — яким його створити, для `edit`/`delete` — який він уже є. Немає — `text` (старий бекенд).
   */
  kind?: ChannelPostKind;
  /**
   * PNG у base64: картка гри (`send`, `edit` — разом із підписом) чи «Оголошення прибрано»
   * (`delete` допису-картинки, якщо видалити не вдасться). Немає в `edit` — лише підпис.
   */
  image?: string;
}

export const CHANNEL_POST_KINDS = ['text', 'photo'] as const;
export type ChannelPostKind = (typeof CHANNEL_POST_KINDS)[number];

export interface ChannelClaimResult {
  items: ChannelPostItem[];
}

export const channelClaimSchema = z
  .object({ limit: z.number().int().min(1).max(CHANNEL_CLAIM_MAX).default(3) })
  .strict();

/** Тіло `POST …/channel/:gameId/sent`: `messageId` — новий допис (`send`) або той, з яким діяли. */
export const channelSentSchema = z
  .object({
    action: z.enum(CHANNEL_POST_ACTIONS),
    messageId: z.number().int().positive(),
    /** Яким вийшов новий допис (`send`); немає — текст (старий бот). */
    kind: z.enum(['text', 'photo']).optional(),
  })
  .strict();
export type ChannelSentInput = z.input<typeof channelSentSchema>;

/** Тіло `POST …/channel/:gameId/failed`. */
export const channelFailedSchema = z
  .object({
    action: z.enum(CHANNEL_POST_ACTIONS),
    /** true — тимчасова помилка: повтор із затримкою; false — без повтору (до наступної доби). */
    retryable: z.boolean(),
    error: z.string().max(1000).optional(),
    /** Найменша затримка повтору (429 `retry_after`), секунди. */
    retryAfterSec: z.number().int().min(0).max(86_400).optional(),
    /** Спроба не рахується (429, решта пачки, зупинка бота). */
    rateLimited: z.boolean().optional(),
    /** Канал недосяжний чи бот без прав: інші дописи теж чекають. */
    channelUnreachable: z.boolean().optional(),
    /** Допису, який редагували, у каналі вже немає. */
    messageGone: z.boolean().optional(),
    /** `send` без відповіді Telegram: допис міг з'явитися, тож повтору немає. */
    uncertain: z.boolean().optional(),
  })
  .strict();
export type ChannelFailedInput = z.input<typeof channelFailedSchema>;

/** Посилання в тексті допису: позиція — у кодових одиницях UTF-16. */
export interface ChannelTextLink {
  type: 'text_link';
  offset: number;
  length: number;
  url: string;
}

/**
 * Щотижнева добірка для каналу (`POST /api/internal/telegram/channel/digest/claim`): картинка з
 * підписом. `week` — понеділок тижня за Києвом (`YYYY-MM-DD`).
 */
export interface ChannelDigestItem {
  week: string;
  chatId: string;
  /** Підпис до картинки (≤ 1024 знаків), простий текст без `parse_mode`. */
  caption: string;
  /** Гіперпосилання в підписі (лише для https-сайту). */
  entities?: ChannelTextLink[];
  /** PNG 1080×1350 у base64; немає — текстовий допис (афіша, План 88: `caption` ≤ 4096). */
  image?: string;
}

export interface ChannelDigestClaimResult {
  item: ChannelDigestItem | null;
}

/** Найдовший підпис до картинки в Telegram. */
export const TELEGRAM_CAPTION_MAX = 1024;

const digestWeek = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const channelDigestWeekSchema = digestWeek;

/** Тіло `POST …/channel/digest/:week/sent`. */
export const channelDigestSentSchema = z
  .object({ messageId: z.number().int().positive() })
  .strict();
export type ChannelDigestSentInput = z.input<typeof channelDigestSentSchema>;

/** Тіло `POST …/channel/digest/:week/failed`. */
export const channelDigestFailedSchema = z
  .object({
    retryable: z.boolean(),
    error: z.string().max(1000).optional(),
    retryAfterSec: z.number().int().min(0).max(86_400).optional(),
    /** Telegram не відповів ясно: допис міг з'явитися, тож повтору немає. */
    uncertain: z.boolean().optional(),
  })
  .strict();
export type ChannelDigestFailedInput = z.input<typeof channelDigestFailedSchema>;
