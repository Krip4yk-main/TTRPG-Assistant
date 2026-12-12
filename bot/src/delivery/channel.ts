import { GrammyError, HttpError, InputFile } from 'grammy';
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
/** Без `retry_after` у 429 — така пауза. */
const RATE_LIMIT_DEFAULT_SEC = 30;
/** Скільки зупинка чекає на останні звіти. */
export const CHANNEL_STOP_FLUSH_MS = 10_000;
/** І на поточний цикл: разом з останніми звітами — менше за `stop_grace_period` (60 с). */
export const CHANNEL_STOP_CYCLE_MS = 40_000;
/** Межа пам'яті для незвітованих дописів. */
const UNREPORTED_MAX = 1000;

type TextOptions = {
  link_preview_options: { is_disabled: boolean };
  /** Розмітка — лише позиціями: `parse_mode` читав би розмітку й у словах майстра. */
  entities?: { type: 'text_link'; offset: number; length: number; url: string }[];
};

/** Підпис до картинки: розмітка — лише позиціями, як і в тексті. */
type CaptionOptions = {
  caption: string;
  caption_entities?: { type: 'text_link'; offset: number; length: number; url: string }[];
};

/** Нова картинка допису разом із підписом. */
type PhotoMedia = { type: 'photo'; media: InputFile } & CaptionOptions;

/** Мінімум від `Api` grammY, потрібний каналу (спрощує тести). */
export type ChannelApi = {
  sendPhoto(
    chatId: string,
    photo: InputFile,
    other: CaptionOptions,
  ): Promise<{ message_id: number }>;
  editMessageMedia(chatId: string, messageId: number, media: PhotoMedia): Promise<unknown>;
  editMessageCaption(chatId: string, messageId: number, other: CaptionOptions): Promise<unknown>;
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

type Report = { sent: ChannelSentInput } | { failed: ChannelFailedInput };

/**
 * Стан між циклами: звіти, що не дійшли до бекенду (останній на гру), коли було останнє звернення
 * до каналу й до коли Telegram просив почекати (429).
 */
export type ChannelState = {
  unreported: Map<number, Report>;
  lastCallAt: number;
  pausedUntil: number;
  stopping: boolean;
};
export const newChannelState = (): ChannelState => ({
  unreported: new Map(),
  lastCallAt: 0,
  pausedUntil: 0,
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
 * саме — 401/404 (токен). Публікація без ясної відповіді (обрив мережі, 5xx) — `uncertain`: допис
 * міг з'явитися, повтор дав би дубль.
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
    const unclear = action === 'send' && err.error_code >= 500;
    return { action, retryable, error, ...(unclear ? { uncertain: true } : {}) };
  }
  const sure = err instanceof HttpError && NOT_SENT.has(String(networkCode(err)));
  return {
    action,
    retryable: true,
    error,
    ...(action === 'send' && !sure ? { uncertain: true } : {}),
  };
}

type Skip = Omit<ChannelFailedInput, 'action'>;
type Log = (msg: string) => void;
type Client = Pick<ChannelDeps, 'client'>;

const maybePosted = (r: Report): boolean =>
  'sent' in r ? r.sent.action === 'send' : r.failed.uncertain === true;

/** Звіт бекенду; не дійшов — запам'ятовується (замість попереднього цієї гри). */
async function report(
  { client }: Client,
  state: ChannelState,
  gameId: number,
  r: Report,
  log: Log,
): Promise<void> {
  try {
    if ('sent' in r) await client.channelSent(gameId, r.sent);
    else await client.channelFailed(gameId, r.failed);
    state.unreported.delete(gameId);
  } catch (err) {
    // Гри вже немає або бекенд такого звіту не прийме ніколи.
    if (err instanceof BackendError && (err.status === 404 || err.status === 400)) {
      state.unreported.delete(gameId);
    } else if (state.unreported.has(gameId) || state.unreported.size < UNREPORTED_MAX) {
      state.unreported.set(gameId, r);
    }
    log(`channel post ${gameId}: report failed (${errName(err)})`);
  }
}

/** Повторює незвітоване, доки не скажуть зупинитися. */
async function flushReports(
  deps: Client,
  state: ChannelState,
  log: Log,
  done: () => boolean,
): Promise<void> {
  for (const [gameId, r] of [...state.unreported]) {
    if (done()) return;
    await report(deps, state, gameId, r, log);
  }
}

/**
 * Один цикл: повторити незвітоване, забрати пачку й виконати по одному, не частіше разу на 3 с.
 * - «message is not modified» — успіх; допису, який видаляємо, вже немає — успіх; редагованого
 *   немає — `messageGone` (чи публікувати знову, вирішує бекенд).
 * - Не вдалося видалити (немає права, допис застарий) — допис замінюється на `text` завдання.
 * - 429 — решта пачки звітується без спроби, і до кінця паузи нового не беремо; недосяжний канал —
 *   без спроби лишаються завдання цього ж чату; зупинка бота — усі.
 * - Збій звіту — запам'ятовується й повторюється; вдруге не публікуємо, а звітуємо.
 */
export async function channelOnce(
  deps: ChannelDeps,
  state: ChannelState = newChannelState(),
): Promise<number> {
  const log = deps.log ?? ((m: string) => logger.warn(m));
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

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

  await flushReports(deps, state, log, () => state.stopping);

  // Зупиняємося — нових завдань не брати.
  if (state.stopping || now() < state.pausedUntil) return 0;
  const items = await deps.client.claimChannel(CHANNEL_BATCH);
  const skipChat = new Map<string, Skip>();
  let skipAll: Skip | null = null;
  for (const item of items) {
    const { gameId, action } = item;
    // Уже опубліковано (чи, можливо, опубліковано), але бекенд про це не знає. Спершу: звіт «без
    // спроби» замінив би цей, і гра вийшла б удруге.
    const known = state.unreported.get(gameId);
    if (known && action === 'send' && maybePosted(known)) {
      await report(deps, state, gameId, known, log);
      continue;
    }
    const stopping = state.stopping
      ? { retryable: true, rateLimited: true, error: 'stopping' }
      : null;
    const skip = skipAll ?? skipChat.get(item.chatId) ?? stopping;
    if (skip) {
      await report(deps, state, gameId, { failed: { ...skip, action } }, log);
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
      const wait = { retryable: true, rateLimited: true };
      if (failure.rateLimited) {
        const retryAfterSec = failure.retryAfterSec ?? RATE_LIMIT_DEFAULT_SEC;
        failure.retryAfterSec = retryAfterSec;
        state.pausedUntil = now() + retryAfterSec * 1000;
        skipAll = { ...wait, error: 'rate limited', retryAfterSec };
      } else if (failure.channelUnreachable) {
        skipChat.set(item.chatId, {
          ...wait,
          error: 'channel unreachable',
          retryAfterSec: UNREACHABLE_RETRY_SEC,
        });
        log('channel unreachable (no access or rights)');
      }
      await report(deps, state, gameId, { failed: failure }, log);
      continue;
    }
    // Новий допис картинкою — так і звітуємо; текстовий — без поля (його приймає й старий бекенд).
    const photo = action === 'send' && item.kind === 'photo' && !!item.image;
    await report(
      deps,
      state,
      gameId,
      { sent: { action, messageId, ...(photo ? { kind: 'photo' as const } : {}) } },
      log,
    );
  }
  return items.length;
}

const errName = (err: unknown): string =>
  err instanceof BackendError ? err.message : err instanceof Error ? err.name : 'unknown';

/** Текст завдання: з гіперпосиланням, якщо бекенд його дав. */
function content({ text, linked }: ChannelPostItem): [string, TextOptions] {
  if (!linked) return [text, PLAIN];
  const { offset, length, url } = linked;
  return [linked.text, { ...PLAIN, entities: [{ type: 'text_link', offset, length, url }] }];
}

/** Підпис завдання (текст із гіперпосиланням, якщо бекенд його дав). */
function caption(item: ChannelPostItem): CaptionOptions {
  const [text, opts] = content(item);
  return { caption: text, ...(opts.entities ? { caption_entities: opts.entities } : {}) };
}

const photoOf = (item: ChannelPostItem): InputFile =>
  new InputFile(Buffer.from(item.image!, 'base64'), `game-${item.gameId}.png`);

/**
 * Дія з дописом. Допис-картинка (`kind: 'photo'`): публікація — картка з підписом; правка — нова
 * картка й підпис разом (без картинки в завданні — лише підпис). Без `kind` — текст, як раніше.
 */
async function perform(api: ChannelApi, item: ChannelPostItem): Promise<number> {
  const photo = item.kind === 'photo';
  if (item.action === 'send') {
    if (photo && item.image) {
      return (await api.sendPhoto(item.chatId, photoOf(item), caption(item))).message_id;
    }
    return (await api.sendMessage(item.chatId, ...content(item))).message_id;
  }
  const messageId = item.messageId!;
  if (item.action === 'edit') {
    if (!photo) await api.editMessageText(item.chatId, messageId, ...content(item));
    else if (item.image) {
      await api.editMessageMedia(item.chatId, messageId, {
        type: 'photo',
        media: photoOf(item),
        ...caption(item),
      });
    } else await api.editMessageCaption(item.chatId, messageId, caption(item));
  } else await api.deleteMessage(item.chatId, messageId);
  return messageId;
}

/** Заміна допису, який не вдалося видалити; уже замінено чи зник — успіх. */
async function replace(api: ChannelApi, item: ChannelPostItem, messageId: number): Promise<number> {
  try {
    if (item.kind !== 'photo') await api.editMessageText(item.chatId, messageId, item.text, PLAIN);
    else if (item.image) {
      // Картка гри не лишається: на її місці — «Оголошення прибрано».
      await api.editMessageMedia(item.chatId, messageId, {
        type: 'photo',
        media: photoOf(item),
        caption: item.text,
      });
    } else await api.editMessageCaption(item.chatId, messageId, { caption: item.text });
  } catch (err) {
    const d = description(err);
    if (!NOT_MODIFIED.test(d) && !GONE.test(d)) throw err;
  }
  return messageId;
}

export type ChannelLoop = {
  /** Один цикл; якщо попередній ще йде — нічого не робить. */
  tick(): Promise<void>;
  /** Зупиняє таймер, чекає поточного циклу (решта пачки — без спроби) й дозвітовує. */
  stop(): Promise<void>;
};

/** Чекає `p`, але не довше за `ms`. */
async function within(p: Promise<unknown>, ms: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([p, new Promise<void>((r) => (timer = setTimeout(r, ms)))]);
  clearTimeout(timer);
}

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
      // Поточний цикл і останні звіти — кожне не довше за межу: бекенд теж може перезапускатися.
      await within(current ?? Promise.resolve(), CHANNEL_STOP_CYCLE_MS);
      let late = false;
      await within(
        flushReports(deps, state, log, () => late),
        CHANNEL_STOP_FLUSH_MS,
      );
      late = true;
    },
  };
}
