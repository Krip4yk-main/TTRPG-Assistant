import { describe, expect, it, vi } from 'vitest';
import { createBackendClient } from './api/backend-client.js';
import { inlineResults } from './inline.js';

const game = {
  id: 7,
  title: 'Ніч над Гаванню',
  description: 'D&D 5e · Онлайн',
  text: 'Ніч над Гаванню\nD&D 5e · Онлайн\n\nhttps://x.example/games/7?utm_source=tg_inline',
  url: 'https://x.example/games/7?utm_source=tg_inline',
  thumbUrl: 'https://x.example/api/og/games/7/image.png',
};

describe('inline results', () => {
  it('a ready announcement with a big link preview and a button to the game', () => {
    const [r] = inlineResults([game], 'Деталі й заявка');
    expect(r).toEqual({
      type: 'article',
      id: '7',
      title: 'Ніч над Гаванню',
      description: 'D&D 5e · Онлайн',
      thumbnail_url: game.thumbUrl,
      input_message_content: {
        message_text: game.text,
        link_preview_options: { url: game.url, prefer_large_media: true },
      },
      reply_markup: { inline_keyboard: [[{ text: 'Деталі й заявка', url: game.url }]] },
    });
  });

  it('no thumbnail — no field', () => {
    const [r] = inlineResults([{ ...game, thumbUrl: null }], 'x');
    expect(r).not.toHaveProperty('thumbnail_url');
  });
});

describe('backend client inlineGames', () => {
  it('POSTs the query (at most 64 chars); errors and an old backend give an empty list', async () => {
    const f = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(
      async () => new Response(JSON.stringify({ items: [game] }), { status: 200 }),
    );
    const client = createBackendClient('http://x/api/internal', 'k', f as unknown as typeof fetch);
    expect(await client.inlineGames('д'.repeat(80))).toEqual([game]);
    const [url, init] = f.mock.calls[0]!;
    expect(url).toBe('http://x/api/internal/telegram/inline-games');
    expect(JSON.parse(init.body as string)).toEqual({ q: 'д'.repeat(64), source: 'tg_inline' });
    await client.inlineGames('🎲'.repeat(70), 'tg_games');
    expect(JSON.parse(f.mock.calls[1]![1].body as string)).toEqual({
      q: '🎲'.repeat(64),
      source: 'tg_games',
    });
    const old = createBackendClient(
      'http://x',
      'k',
      (async () => new Response(null, { status: 404 })) as unknown as typeof fetch,
    );
    expect(await old.inlineGames('')).toEqual([]);
  });
});
