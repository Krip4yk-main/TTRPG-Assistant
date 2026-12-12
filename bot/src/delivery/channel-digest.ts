import { InputFile } from 'grammy';
import type { ChannelDigestFailedInput, ChannelDigestItem, ChannelTextLink } from '@nri/shared';
import { BackendError, type BackendClient } from '../api/backend-client.js';
import { logger } from '../lib/logger.js';
import { classifyChannelError } from './channel.js';

/** Добірка — раз на тиждень, тож опитуємо рідко. */
export const DIGEST_POLL_EVERY_MS = 60_000;
/** Старий бекенд без маршруту — ще рідше. */
const DIGEST_UNSUPPORTED_EVERY_MS = 30 * 60_000;

/** Мінімум від `Api` grammY для добірки (спрощує тести). */
export type DigestApi = {
  sendPhoto(
    chatId: string,
    photo: InputFile,
    other: { caption: string; caption_entities?: ChannelTextLink[] },
  ): Promise<{ message_id: number }>;
};

export type DigestDeps = {
  client: Pick<BackendClient, 'claimChannelDigest' | 'channelDigestSent' | 'channelDigestFailed'>;
  api: DigestApi;
  log?: (msg: string) => void;
};

/** Опубліковано, але бекенд ще не знає: спершу звіт, удруге не публікуємо. */
export type DigestState = { unreported: { week: string; messageId: number } | null };

const errName = (err: unknown): string =>
  err instanceof BackendError ? err.message : err instanceof Error ? err.name : 'unknown';

async function publish(api: DigestApi, item: ChannelDigestItem): Promise<number> {
  const photo = new InputFile(Buffer.from(item.image, 'base64'), `vidkryti-igry-${item.week}.png`);
  const sent = await api.sendPhoto(item.chatId, photo, {
    caption: item.caption,
    ...(item.entities?.length ? { caption_entities: item.entities } : {}),
  });
  return sent.message_id;
}

/**
 * Один цикл: дозвітувати опубліковане, забрати добірку й опублікувати картинкою з підписом. Помилка
 * Telegram — звіт `failed` (неясна відповідь — без повтору, щоб не вийшло двох дописів).
 */
export async function digestOnce(deps: DigestDeps, state: DigestState): Promise<boolean> {
  const log = deps.log ?? ((m: string) => logger.warn(m));
  if (state.unreported) {
    const { week, messageId } = state.unreported;
    try {
      await deps.client.channelDigestSent(week, messageId);
    } catch (err) {
      if (!(err instanceof BackendError && (err.status === 404 || err.status === 400))) throw err;
    }
    state.unreported = null;
  }
  const item = await deps.client.claimChannelDigest();
  if (!item) return false;
  let messageId: number;
  try {
    messageId = await publish(deps.api, item);
  } catch (err) {
    const { retryable, error, retryAfterSec, uncertain } = classifyChannelError(err, 'send');
    const failed: ChannelDigestFailedInput = {
      retryable,
      ...(error ? { error } : {}),
      ...(retryAfterSec !== undefined ? { retryAfterSec } : {}),
      ...(uncertain ? { uncertain } : {}),
    };
    log(`channel digest ${item.week}: not posted (${errName(err)})`);
    await deps.client.channelDigestFailed(item.week, failed);
    return true;
  }
  state.unreported = { week: item.week, messageId };
  await deps.client.channelDigestSent(item.week, messageId);
  state.unreported = null;
  return true;
}

/** Окремий рідкий цикл добірки: її збої не торкаються дописів ігор і сповіщень. */
export function startDigestLoop(deps: DigestDeps): { stop(): Promise<void> } {
  const log = deps.log ?? ((m: string) => logger.warn(m));
  const state: DigestState = { unreported: null };
  let timer: NodeJS.Timeout | undefined;
  let current: Promise<void> | null = null;
  let stopped = false;
  const run = (): void => {
    let delay = DIGEST_POLL_EVERY_MS;
    current = digestOnce(deps, state)
      .then(
        () => undefined,
        (err: unknown) => {
          if (err instanceof BackendError && err.status === 404) {
            delay = DIGEST_UNSUPPORTED_EVERY_MS;
            return;
          }
          log(`channel digest poll failed (${errName(err)})`);
        },
      )
      .finally(() => {
        current = null;
        if (!stopped) timer = setTimeout(run, delay);
      });
  };
  timer = setTimeout(run, DIGEST_POLL_EVERY_MS);
  return {
    async stop() {
      stopped = true;
      clearTimeout(timer);
      await current;
    },
  };
}
