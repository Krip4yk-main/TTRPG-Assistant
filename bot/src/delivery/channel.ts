import { GrammyError, HttpError } from 'grammy';
import type { ChannelFailedInput, ChannelPostItem, ChannelSentInput } from '@nri/shared';
import { BackendError, type BackendClient } from '../api/backend-client.js';
import { logger } from '../lib/logger.js';
import { classifySendError } from './poller.js';

export const CHANNEL_POLL_EVERY_MS = 10_000;
/** Бекенд ще не знає про канал (старий): наступна спроба. */
export const CHANNEL_UNSUPPORTED_EVERY_MS = 10 * 60_000;
export const CHANNEL_BATCH = 3;
/** Не частіше одного звернення до каналу за стільки (межа Telegram — 20 на хв на чат). */
export const CHANNEL_SPACING_MS = 3000;
/** Таймаут звернення до Telegram: пачка має вкластися в лок видачі бекенду (4 хв). */
export const CHANNEL_API_TIMEOUT_SEC = 20;
/** Решта пачки, коли канал недосяжний, чекає стільки. */
const UNREACHABLE_RETRY_SEC = 15 * 60;
/** Межа пам'яті для незвітованих дописів. */
const UNREPORTED_MAX = 1000;

type TextOptions = { link_preview_options: { is_disabled: boolean } };

/** Мінімум від `Api` grammY, потрібний каналу (спрощує тести). */
export type ChannelApi = {
  sendMessage(chatId: string, text: string, other: TextOptions): Promise<{ message_id: number }>;
  editMessageText(
    chatId: string,
    messageId: number,
    text: string,
    other: TextOptions,
  ): Promise<unknown>;
  deleteMessage(chatId: string, messageId: number): Promise<unknown>;
};

export type ChannelDeps = {
  client: Pick<BackendClient, 'claimChannel' | 'channelSent' | 'channelFailed'>;
  api: ChannelApi;
  log?: (msg: string) => void;
  /** Пауза й годинник (для тестів). */
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
};

/** Стан між циклами: звіти, що не дійшли до бекенду, і коли було останнє звернення до каналу. */
export type ChannelState = {
  unreported: Map<number, ChannelSentInput>;
  lastCallAt: number;
  stopping: boolean;
};
export const newChannelState = (): ChannelState => ({
  unreported: new Map(),
  lastCallAt: 0,
  stopping: false,
});

/** Прев'ю посилання показало б опис і обкладинку, яких у дописі немає, і не оновлювалося б. */
const PLAIN: TextOptions = { link_preview_options: { is_disabled: true } };

const description = (err: unknown): string => (err instanceof GrammyError ? err.description : '');
const NOT_MODIFIED = /message is not modified/i;
const GONE = /message to (edit|delete) not found|MESSAGE_ID_INVALID|message identifier is not/i;
const NO_ACCESS =
  /chat not found|CHAT_ADMIN_REQUIRED|CHAT_WRITE_FORBIDDEN|administrator rights|not enough rights|have no rights|not a member|was kicked|PEER_ID_INVALID/i;
/** Запит точно не дійшов до Telegram. */
const NOT_SENT = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED']);

function networkCode(err: HttpError): unknown {
  const inner = err.error as { code?: unknown; cause?: { code?: unknown } } | null | undefined;
  return inner?.code ?? inner?.cause?.code;
}

/**
 * Класифікація помилки каналу. Відрізняється від особистих (`classifySendError`): немає доступу чи
 * прав (403, chat not found) — не остаточно, бо власник може виправити, але чекають усі дописи; те
 * саме — 401/404 (токен). Публікація, відповіді на яку немає, — `uncertain`: повтор дав би дубль.
 */
export function classifyChannelError(
  err: unknown,
  action: ChannelPostItem['action'],
): ChannelFailedInput {
  const base = classifySendError(err);
  const { retryable, error } = base;
  if (err instanceof GrammyError) {
    if (base.rateLimited) return { ...base, action };
    if (action === 'edit' && err.error_code === 400 && GONE.test(err.description)) {
      return { action, retryable: false, messageGone: true, error };
    }
    if ([401, 403, 404].includes(err.error_code) || NO_ACCESS.test(err.description)) {
      return { action, retryable: true, channelUnreachable: true, error };
    }
    return { action, retryable, error };
  }
  const sure = err instanceof HttpError && NOT_SENT.has(String(networkCode(err)));
  return {
    action,
    retryable: true,
    error,
    ...(action === 'send' && !sure ? { uncertain: true } : {}),
  };
}

/**
 * Один цикл: повторити незвітоване, забрати пачку й виконати по одному, не частіше разу на 3 с.
 * - «message is not modified» — успіх; допису, який видаляємо, вже немає — успіх; редагованого
 *   немає — `messageGone` (чи публікувати знову, вирішує бекенд).
 * - Не вдалося видалити (немає права, допис застарий) — допис замінюється на `text` завдання.
 * - 429 чи недосяжний канал — решта пачки звітується без спроби; зупинка бота — теж.
 * - Збій звіту про успіх — запам'ятовується: вдруге не публікуємо, а звітуємо.
 */
export async function channelOnce(
  deps: ChannelDeps,
  state: ChannelState = newChannelState(),
): Promise<number> {
  const log = deps.log ?? ((m: string) => logger.warn(m));
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

  const reportSent = async (gameId: number, input: ChannelSentInput): Promise<void> => {
    try {
      await deps.client.channelSent(gameId, input);
      state.unreported.delete(gameId);
    } catch (err) {
      // Гри вже немає або бекенд такого звіту не прийме ніколи.
      if (err instanceof BackendError && (err.status === 404 || err.status === 400)) {
        state.unreported.delete(gameId);
      } else if (state.unreported.size < UNREPORTED_MAX) state.unreported.set(gameId, input);
      log(`channel post ${gameId}: report failed (${errName(err)})`);
    }
  };
  const reportFailed = async (gameId: number, input: ChannelFailedInput): Promise<void> => {
    try {
      await deps.client.channelFailed(gameId, input);
    } catch (err) {
      log(`channel post ${gameId}: report failed (${errName(err)})`);
    }
  };
  /** Звернення до каналу з паузою від попереднього. */
  const call = async <T>(run: () => Promise<T>): Promise<T> => {
    const wait = state.lastCallAt + CHANNEL_SPACING_MS - now();
    if (wait > 0) await sleep(wait);
    try {
      return await run();
    } finally {
      state.lastCallAt = now();
    }
  };

  for (const [gameId, input] of [...state.unreported]) await reportSent(gameId, input);

  const items = await deps.client.claimChannel(CHANNEL_BATCH);
  let skipRest: Omit<ChannelFailedInput, 'action'> | null = null;
  for (const item of items) {
    const { gameId, action } = item;
    const pause = state.stopping ? { retryable: true, rateLimited: true, error: 'stopping' } : null;
    const skip = skipRest ?? pause;
    if (skip) {
      await reportFailed(gameId, { ...skip, action });
      continue;
    }
    // Уже опубліковано, але бекенд про це не знає.
    const known = state.unreported.get(gameId);
    if (known?.action === 'send' && action === 'send') {
      await reportSent(gameId, known);
      continue;
    }
    let messageId: number;
    try {
      messageId = await call(() => perform(deps.api, item)).catch(async (err: unknown) => {
        if (action === 'send' || item.messageId === null) throw err;
        const d = description(err);
        if (action === 'edit' && NOT_MODIFIED.test(d)) return item.messageId;
        if (action === 'delete') {
          if (GONE.test(d)) return item.messageId;
          // Лише відмова саме видалити: недосяжний канал чи 429 заміна не обійде.
          if (err instanceof GrammyError && err.error_code === 400 && !/chat not found/i.test(d)) {
            return call(() => replace(deps.api, item, item.messageId!));
          }
        }
        throw err;
      });
    } catch (err) {
      const failure = classifyChannelError(err, action);
      if (failure.rateLimited || failure.channelUnreachable) {
        skipRest = {
          retryable: true,
          rateLimited: true,
          error: failure.rateLimited ? 'rate limited' : 'channel unreachable',
          ...(failure.channelUnreachable ? { retryAfterSec: UNREACHABLE_RETRY_SEC } : {}),
          ...(failure.retryAfterSec !== undefined ? { retryAfterSec: failure.retryAfterSec } : {}),
        };
        if (failure.channelUnreachable) log('channel unreachable (no access or rights)');
      }
      await reportFailed(gameId, failure);
      continue;
    }
    await reportSent(gameId, { action, messageId });
  }
  return items.length;
}

const errName = (err: unknown): string =>
  err instanceof BackendError ? err.message : err instanceof Error ? err.name : 'unknown';

async function perform(api: ChannelApi, item: ChannelPostItem): Promise<number> {
  if (item.action === 'send') {
    return (await api.sendMessage(item.chatId, item.text, PLAIN)).message_id;
  }
  const messageId = item.messageId!;
  if (item.action === 'edit') await api.editMessageText(item.chatId, messageId, item.text, PLAIN);
  else await api.deleteMessage(item.chatId, messageId);
  return messageId;
}

/** Заміна тексту допису, який не вдалося видалити; уже замінено чи зник — успіх. */
async function replace(api: ChannelApi, item: ChannelPostItem, messageId: number): Promise<number> {
  try {
    await api.editMessageText(item.chatId, messageId, item.text, PLAIN);
  } catch (err) {
    const d = description(err);
    if (!NOT_MODIFIED.test(d) && !GONE.test(d)) throw err;
  }
  return messageId;
}

export type ChannelLoop = {
  /** Один цикл; якщо попередній ще йде — нічого не робить. */
  tick(): Promise<void>;
  /** Зупиняє таймер і чекає завершення поточного циклу (решта пачки — без спроби). */
  stop(): Promise<void>;
};

/** Окремий цикл каналу: його збої не торкаються доставки особистих сповіщень. */
export function startChannelLoop(deps: ChannelDeps): ChannelLoop {
  const log = deps.log ?? ((m: string) => logger.warn(m));
  const state = newChannelState();
  let timer: NodeJS.Timeout | undefined;
  let current: Promise<void> | null = null;
  let delay = CHANNEL_POLL_EVERY_MS;

  const tick = (): Promise<void> => {
    if (current || state.stopping) return current ?? Promise.resolve();
    current = channelOnce(deps, state)
      .then(
        () => {
          delay = CHANNEL_POLL_EVERY_MS;
        },
        (err: unknown) => {
          // Старий бекенд: маршруту немає — тихо й рідко.
          if (err instanceof BackendError && err.status === 404) {
            delay = CHANNEL_UNSUPPORTED_EVERY_MS;
            return;
          }
          delay = CHANNEL_POLL_EVERY_MS;
          log(`channel poll failed (${errName(err)})`);
        },
      )
      .finally(() => {
        current = null;
      });
    return current;
  };

  const schedule = (): void => {
    if (state.stopping) return;
    timer = setTimeout(() => void tick().then(schedule), delay);
  };
  schedule();

  return {
    tick,
    async stop() {
      state.stopping = true;
      if (timer) clearTimeout(timer);
      await current;
    },
  };
}
