import type { InlineGameDto } from '@nri/shared';
import type { InlineQueryResultArticle } from 'grammy/types';

/** Скільки секунд Telegram кешує відповідь на однаковий запит (для всіх — результат не особистий). */
export const INLINE_CACHE_SEC = 60;

/**
 * Результати inline-режиму (`@бот` у будь-якому чаті): кожна гра — готове оголошення з кнопкою
 * «Деталі й заявка» і великим прев'ю посилання (картка гри з сайту).
 */
export function inlineResults(
  games: readonly InlineGameDto[],
  button: string,
): InlineQueryResultArticle[] {
  return games.map((g) => ({
    type: 'article',
    id: String(g.id),
    title: g.title,
    description: g.description,
    ...(g.thumbUrl ? { thumbnail_url: g.thumbUrl } : {}),
    input_message_content: {
      message_text: g.text,
      link_preview_options: { url: g.url, prefer_large_media: true },
    },
    reply_markup: { inline_keyboard: [[{ text: button, url: g.url }]] },
  }));
}
