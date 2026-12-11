import { describe, expect, it, vi } from 'vitest';
import { createBackendClient } from './api/backend-client.js';
import type { BackendClient, LinkResult, WhoisResult } from './api/backend-client.js';
import { handleStart, makeT } from './bot.js';
import uk from './i18n/uk.json' with { type: 'json' };
import { VOICES } from './i18n/voices.js';
import { botLinks } from './profile.js';

const t = makeT();
const from = { id: 42, username: 'hero_tg', first_name: 'Hero' };
const links = botLinks('https://nri.example', 'https://t.me/nri_games');

function setup(match: string, result: LinkResult, who: WhoisResult | null = { linked: false }) {
  const reply = vi.fn<(text: string, other?: object) => Promise<void>>(async () => undefined);
  const client: Pick<BackendClient, 'linkTelegram' | 'whois'> = {
    linkTelegram: vi.fn(async () => result),
    whois: vi.fn(async () => who),
  };
  return { reply, client, ctx: { match, from, reply } };
}

describe('handleStart', () => {
  it('links with the token and replies link.success with nickname', async () => {
    const { ctx, client, reply } = setup('abc', { ok: true, nickname: 'Gandalf' });
    await handleStart(ctx, client, t, links);
    expect(client.linkTelegram).toHaveBeenCalledWith('abc', 42, 'hero_tg');
    expect(reply).toHaveBeenCalledWith(uk.link.success.replace('{nickname}', 'Gandalf'));
  });

  it('speaks in the voice of the linked account design', async () => {
    const { ctx, client, reply } = setup('abc', { ok: true, nickname: 'N', theme: 'dungeon' });
    await handleStart(ctx, client, t, links);
    expect(reply).toHaveBeenCalledWith(VOICES.dungeon.link.success.replace('{nickname}', 'N'));
  });

  it('falls back to first_name when there is no username', async () => {
    const { client, reply } = setup('abc', { ok: true, nickname: 'N' });
    await handleStart(
      { match: 'abc', from: { id: 1, first_name: 'Bob' }, reply },
      client,
      t,
      links,
    );
    expect(client.linkTelegram).toHaveBeenCalledWith('abc', 1, 'Bob');
  });

  it.each(['taken', 'expired', 'banned', 'already', 'error'] as const)(
    'maps %s',
    async (reason) => {
      const { ctx, client, reply } = setup('abc', { ok: false, reason });
      await handleStart(ctx, client, t, links);
      expect(reply).toHaveBeenCalledWith(uk.link[reason]);
    },
  );

  it('прив’язаний Telegram — «з поверненням» голосом дизайну, без інструкції прив’язки', async () => {
    const { ctx, client, reply } = setup(
      '',
      { ok: true, nickname: 'x' },
      {
        linked: true,
        nickname: 'Мандрівниця',
      },
    );
    await handleStart(ctx, client, t, links);
    expect(client.whois).toHaveBeenCalledWith(42);
    expect(client.linkTelegram).not.toHaveBeenCalled();
    const [text, other] = reply.mock.calls[0]!;
    expect(text).toBe(uk.start.welcomeLinked.replace('{nickname}', 'Мандрівниця'));
    expect(text).not.toContain('Підключити Telegram');
    expect(other).toMatchObject({
      reply_markup: {
        inline_keyboard: [
          [{ text: 'Відкрити сайт', url: 'https://nri.example/?utm_source=bot' }],
          [
            {
              text: 'Налаштувати сповіщення',
              url: 'https://nri.example/settings/notifications?utm_source=bot',
            },
          ],
          [{ text: 'Канал з іграми', url: 'https://t.me/nri_games' }],
        ],
      },
    });
  });

  it('прив’язаний без нікнейма — без імені', async () => {
    const { ctx, client, reply } = setup(
      '',
      { ok: true, nickname: 'x' },
      {
        linked: true,
        nickname: null,
      },
    );
    await handleStart(ctx, client, t, links);
    expect(reply.mock.calls[0]![0]).toBe(uk.start.welcomeLinkedNoName);
  });

  it('бекенд не відповів — звичайне привітання з прив’язкою', async () => {
    const { ctx, client, reply } = setup('', { ok: true, nickname: 'x' }, null);
    await handleStart(ctx, client, t, links);
    expect(reply.mock.calls[0]![0]).toBe(uk.start.welcome);
  });

  it('replies welcome without a token and does not call the backend', async () => {
    const { ctx, client, reply } = setup('', { ok: true, nickname: 'x' });
    await handleStart(ctx, client, t, links);
    expect(client.linkTelegram).not.toHaveBeenCalled();
    expect(reply).toHaveBeenCalledWith(uk.start.welcome, {
      reply_markup: {
        inline_keyboard: [
          [{ text: 'Відкрити сайт', url: 'https://nri.example/?utm_source=bot' }],
          [{ text: 'Підключити Telegram', url: 'https://nri.example/account?utm_source=bot' }],
          [{ text: 'Канал з іграми', url: 'https://t.me/nri_games' }],
        ],
      },
      link_preview_options: { is_disabled: true },
    });
  });
});

describe('createBackendClient', () => {
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  const make = (res: Response | Error) => {
    const f = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => {
      if (res instanceof Error) throw res;
      return res;
    });
    return {
      f,
      client: createBackendClient('http://x/api/internal/', 'k', f as unknown as typeof fetch),
    };
  };

  it('sends key and body, returns nickname on success', async () => {
    const { f, client } = make(json(200, { ok: true, nickname: 'Hero' }));
    expect(await client.linkTelegram('tok', 7, 'n')).toEqual({ ok: true, nickname: 'Hero' });
    const [url, init] = f.mock.calls[0]!;
    expect(url).toBe('http://x/api/internal/telegram/link');
    expect((init.headers as Record<string, string>)['x-internal-key']).toBe('k');
    expect(JSON.parse(init.body as string)).toEqual({
      token: 'tok',
      telegramId: 7,
      displayName: 'n',
    });
  });

  it('passes the account design; not a string (or an old backend) → no design', async () => {
    const link = (theme: unknown) =>
      make(json(200, { ok: true, nickname: 'Hero', theme })).client.linkTelegram('tok', 7, 'n');
    expect(await link('dungeon')).toEqual({ ok: true, nickname: 'Hero', theme: 'dungeon' });
    expect(await link(7)).toEqual({ ok: true, nickname: 'Hero' });
  });

  it.each([
    [409, 'IDENTITY_TAKEN', 'taken'],
    [404, 'NOT_FOUND', 'expired'],
    [403, 'IDENTITY_BANNED', 'banned'],
    [409, 'PROVIDER_ALREADY_LINKED', 'already'],
    [401, 'UNAUTHENTICATED', 'error'],
    [500, 'INTERNAL', 'error'],
  ] as const)('maps %i %s -> %s', async (status, code, reason) => {
    const { client } = make(json(status, { error: { code } }));
    expect(await client.linkTelegram('t', 1, 'n')).toEqual({ ok: false, reason });
  });

  it('passes an abort signal; a hung backend times out -> error', async () => {
    const { f, client } = make(json(200, { ok: true, nickname: 'Hero' }));
    await client.linkTelegram('t', 1, 'n');
    expect(f.mock.calls[0]![1].signal).toBeInstanceOf(AbortSignal);

    const hung = vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal!.addEventListener('abort', () => reject(init.signal!.reason));
        }),
    );
    const slow = createBackendClient('http://x', 'k', hung as unknown as typeof fetch, 20);
    expect(await slow.linkTelegram('t', 1, 'n')).toEqual({ ok: false, reason: 'error' });
  });

  it('network failure -> error', async () => {
    const { client } = make(new Error('down'));
    expect(await client.linkTelegram('t', 1, 'n')).toEqual({ ok: false, reason: 'error' });
  });
});

describe('createBackendClient outbox', () => {
  const make = (res: Response) => {
    const f = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => res);
    return {
      f,
      client: createBackendClient('http://x/api/internal', 'k', f as unknown as typeof fetch),
    };
  };

  it('claim POSTs the limit with the key and returns items', async () => {
    const items = [
      {
        id: 1,
        chatId: '5',
        kind: 'game.started',
        params: {},
        buttons: null,
        attempts: 0,
        timeZone: null,
        silent: false,
      },
    ];
    const { f, client } = make(new Response(JSON.stringify({ items }), { status: 200 }));
    expect(await client.claimOutbox(20)).toEqual(items);
    const [url, init] = f.mock.calls[0]!;
    expect(url).toBe('http://x/api/internal/telegram/outbox/claim');
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>)['x-internal-key']).toBe('k');
    expect(JSON.parse(init.body as string)).toEqual({ limit: 20 });
  });

  it('sent / failed hit the right paths; non-2xx throws', async () => {
    const { f, client } = make(new Response(null, { status: 204 }));
    await client.markSent(3);
    await client.markFailed(4, { retryable: false, error: 'e' });
    expect(f.mock.calls.map((c) => c[0])).toEqual([
      'http://x/api/internal/telegram/outbox/3/sent',
      'http://x/api/internal/telegram/outbox/4/failed',
    ]);
    expect(JSON.parse(f.mock.calls[1]![1].body as string)).toEqual({
      retryable: false,
      error: 'e',
    });
    const bad = make(new Response('{}', { status: 401 }));
    await expect(bad.client.claimOutbox(1)).rejects.toThrow('backend responded 401');
  });
});

describe('createBackendClient telegramAction', () => {
  const make = (res: Response | Error) => {
    const f = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => {
      if (res instanceof Error) throw res;
      return res;
    });
    return {
      f,
      client: createBackendClient('http://x/api/internal', 'k', f as unknown as typeof fetch),
    };
  };
  const body = { telegramId: 42, action: 'approve', id: 9 } as const;

  it('POSTs the action with the key and returns the result', async () => {
    const { f, client } = make(
      new Response(JSON.stringify({ ok: true, result: 'approved' }), { status: 200 }),
    );
    expect(await client.telegramAction(body)).toEqual({ ok: true, result: 'approved' });
    const [url, init] = f.mock.calls[0]!;
    expect(url).toBe('http://x/api/internal/telegram/action');
    expect((init.headers as Record<string, string>)['x-internal-key']).toBe('k');
    expect(JSON.parse(init.body as string)).toEqual(body);
  });

  it('passes overMax through; a malformed one is ignored', async () => {
    const act = (overMax: unknown) =>
      make(
        new Response(JSON.stringify({ ok: true, result: 'approved', overMax }), { status: 200 }),
      ).client.telegramAction(body);
    expect(await act({ count: 6, max: 4 })).toEqual({
      ok: true,
      result: 'approved',
      overMax: { count: 6, max: 4 },
    });
    for (const bad of [null, 'x', { count: '6', max: 4 }, { count: 6 }]) {
      expect(await act(bad)).toEqual({ ok: true, result: 'approved' });
    }
  });

  it('maps error codes; NOT_LINKED from details; network → ERROR', async () => {
    const err = (status: number, error: unknown) =>
      make(new Response(JSON.stringify({ error }), { status })).client.telegramAction(body);
    expect(await err(403, { code: 'FORBIDDEN' })).toEqual({ ok: false, code: 'FORBIDDEN' });
    expect(await err(404, { code: 'NOT_FOUND', details: { reason: 'NOT_LINKED' } })).toEqual({
      ok: false,
      code: 'NOT_LINKED',
    });
    expect(await err(500, null)).toEqual({ ok: false, code: 'ERROR' });
    expect(await make(new Error('down')).client.telegramAction(body)).toEqual({
      ok: false,
      code: 'ERROR',
    });
  });
});

describe('createBackendClient whois', () => {
  const make = (res: Response | Error) => {
    const f = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => {
      if (res instanceof Error) throw res;
      return res;
    });
    return {
      f,
      client: createBackendClient('http://x/api/internal', 'k', f as unknown as typeof fetch),
    };
  };
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

  it('POSTs telegramId with the key; linked → nickname and design', async () => {
    const { f, client } = make(json({ linked: true, nickname: 'N', theme: 'dungeon' }));
    expect(await client.whois(42)).toEqual({ linked: true, nickname: 'N', theme: 'dungeon' });
    const [url, init] = f.mock.calls[0]!;
    expect(url).toBe('http://x/api/internal/telegram/whois');
    expect((init.headers as Record<string, string>)['x-internal-key']).toBe('k');
    expect(JSON.parse(init.body as string)).toEqual({ telegramId: 42 });
  });

  it('not linked; no nickname → null; design not a string → none', async () => {
    expect(await make(json({ linked: false })).client.whois(1)).toEqual({ linked: false });
    expect(await make(json({ linked: true, nickname: 5, theme: 7 })).client.whois(1)).toEqual({
      linked: true,
      nickname: null,
    });
  });

  it('old backend (404), malformed answer or network failure → null', async () => {
    expect(await make(json({ error: { code: 'NOT_FOUND' } }, 404)).client.whois(1)).toBeNull();
    expect(await make(json({ nope: true })).client.whois(1)).toBeNull();
    expect(await make(new Error('down')).client.whois(1)).toBeNull();
  });
});
