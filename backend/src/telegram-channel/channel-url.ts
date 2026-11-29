import type { Env } from '../config/env.js';

type ChannelEnv = Pick<Env, 'TELEGRAM_GAMES_CHANNEL_ID' | 'TELEGRAM_GAMES_CHANNEL_URL'>;

/** Посилання на канал для сайту; `null` — канал вимкнено або він без публічного посилання. */
export function channelUrl(env: ChannelEnv): string | null {
  const id = env.TELEGRAM_GAMES_CHANNEL_ID;
  if (!id) return null;
  if (env.TELEGRAM_GAMES_CHANNEL_URL) return env.TELEGRAM_GAMES_CHANNEL_URL;
  return id.startsWith('@') ? `https://t.me/${id.slice(1)}` : null;
}

/** Посилання на допис у чаті `chatId`; `null` — публічної назви каналу не знаємо. */
export function channelPostUrl(env: ChannelEnv, chatId: string, messageId: number): string | null {
  const ours = chatId === env.TELEGRAM_GAMES_CHANNEL_ID ? channelUrl(env) : null;
  const url = chatId.startsWith('@') ? `https://t.me/${chatId.slice(1)}` : ours;
  // Запрошення (`t.me/+…`) — не назва каналу.
  return url && /^https:\/\/t\.me\/[A-Za-z][A-Za-z0-9_]{3,31}$/.test(url)
    ? `${url}/${messageId}`
    : null;
}
