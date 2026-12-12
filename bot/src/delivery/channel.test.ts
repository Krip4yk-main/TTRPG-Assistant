import { afterEach, describe, expect, it, vi } from 'vitest';
import { GrammyError, InputFile, HttpError } from 'grammy';
import type { ChannelPostItem } from '@nri/shared';
import { BackendError, createBackendClient } from '../api/backend-client.js';
import {
  CHANNEL_POLL_EVERY_MS,
  CHANNEL_STOP_CYCLE_MS,
  CHANNEL_STOP_FLUSH_MS,
  CHANNEL_SPACING_MS,
  CHANNEL_UNSUPPORTED_EVERY_MS,
  channelOnce,
  classifyChannelError,
  newChannelState,
  startChannelLoop,
  type ChannelDeps,
} from './channel.js';
import { startPoller } from './poller.js';

const tgError = (code: number, description: string, parameters = {}) =>
  new GrammyError(
    'failed',
    { ok: false, error_code: code, description, parameters },
    'sendMessage',
    {},
  );
const netError = (code?: string) =>
  new HttpError('Network request failed', Object.assign(new Error('x'), { code }));

const item = (gameId: number, extra: Partial<ChannelPostItem> = {}): ChannelPostItem => ({
  gameId,
  chatId: '@nri_games',
  action: 'send',
  messageId: null,
  text: `Гра <b>${gameId}</b>`,
  ...extra,
});
const edit = (gameId: number) => item(gameId, { action: 'edit', messageId: 500 + gameId });
const del = (gameId: number) =>
  item(gameId, { action: 'delete', messageId: 500 + gameId, text: 'Оголошення прибрано' });

/** Фальшивий Telegram і бекенд; годинник іде лише від `sleep`. */
function setup(items: ChannelPostItem[]) {
  let clock = 1_000_000;
  const client = {
    claimChannel: vi.fn(async () => items),
    channelSent: vi.fn(async () => undefined),
    channelFailed: vi.fn(async () => undefined),
  };
  const api = {
    sendMessage: vi.fn(async () => ({ message_id: 77 })),
    editMessageText: vi.fn(async (): Promise<unknown> => ({})),
    deleteMessage: vi.fn(async (): Promise<unknown> => true),
    sendPhoto: vi.fn(async () => ({ message_id: 88 })),
    editMessageMedia: vi.fn(async (): Promise<unknown> => ({})),
    editMessageCaption: vi.fn(async (): Promise<unknown> => ({})),
  };
  const log = vi.fn();
  const sleep = vi.fn(async (ms: number) => {
    clock += ms;
  });
  const deps: ChannelDeps = { client, api, log, sleep, now: () => clock };
  return { client, api, log, sleep, deps };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('channelOnce', () => {
  it('гіперпосилання — позицією, без parse_mode; слова майстра лишаються як є', async () => {
    const linked = {
      text: '<b>*Гра*\n\nДеталі',
      offset: 10,
      length: 6,
      url: 'https://x.example/games/1',
    };
    const { api, deps } = setup([
      item(1, { linked }),
      item(2, { action: 'edit', messageId: 502, linked }),
    ]);
    await channelOnce(deps);
    const other = {
      link_preview_options: { is_disabled: true },
      entities: [{ type: 'text_link', offset: 10, length: 6, url: linked.url }],
    };
    expect(api.sendMessage.mock.calls).toEqual([['@nri_games', linked.text, other]]);
    expect(api.editMessageText.mock.calls).toEqual([['@nri_games', 502, linked.text, other]]);
  });

  it('публікує простий текст без прев’ю й звітує message_id', async () => {
    const { client, api, deps } = setup([item(1)]);
    expect(await channelOnce(deps)).toBe(1);
    expect(client.claimChannel).toHaveBeenCalledWith(3);
    expect(api.sendMessage.mock.calls).toEqual([
      ['@nri_games', 'Гра <b>1</b>', { link_preview_options: { is_disabled: true } }],
    ]);
    expect(client.channelSent).toHaveBeenCalledWith(1, {
      action: 'send',
      messageId: 77,
      kind: 'text',
    });
    expect(client.channelFailed).not.toHaveBeenCalled();
  });

  it('редагує й видаляє', async () => {
    const { client, api, deps } = setup([edit(1), del(2)]);
    await channelOnce(deps);
    expect(api.editMessageText).toHaveBeenCalledWith('@nri_games', 501, 'Гра <b>1</b>', {
      link_preview_options: { is_disabled: true },
    });
    expect(api.deleteMessage).toHaveBeenCalledWith('@nri_games', 502);
    expect(client.channelSent.mock.calls).toEqual([
      [1, { action: 'edit', messageId: 501 }],
      [2, { action: 'delete', messageId: 502 }],
    ]);
  });

  it('не частіше одного звернення за 3 с, зокрема між циклами', async () => {
    const { sleep, deps } = setup([item(1), item(2)]);
    const state = newChannelState();
    await channelOnce(deps, state);
    expect(sleep.mock.calls).toEqual([[CHANNEL_SPACING_MS]]);
    await channelOnce(deps, state);
    expect(sleep).toHaveBeenCalledTimes(3);
  });

  it('«message is not modified» — успіх', async () => {
    const { client, api, deps } = setup([edit(1)]);
    api.editMessageText.mockRejectedValue(tgError(400, 'Bad Request: message is not modified: …'));
    await channelOnce(deps);
    expect(client.channelSent).toHaveBeenCalledWith(1, { action: 'edit', messageId: 501 });
  });

  it('«message to edit not found» — messageGone, сам бот нового допису не робить', async () => {
    const { client, api, deps } = setup([edit(1)]);
    api.editMessageText.mockRejectedValue(tgError(400, 'Bad Request: message to edit not found'));
    await channelOnce(deps);
    expect(client.channelFailed).toHaveBeenCalledWith(1, {
      action: 'edit',
      retryable: false,
      messageGone: true,
      error: '400: Bad Request: message to edit not found',
    });
    expect(api.sendMessage).not.toHaveBeenCalled();
  });

  it('видаляти нічого — успіх', async () => {
    const { client, api, deps } = setup([del(1)]);
    api.deleteMessage.mockRejectedValue(tgError(400, 'Bad Request: message to delete not found'));
    await channelOnce(deps);
    expect(client.channelSent).toHaveBeenCalledWith(1, { action: 'delete', messageId: 501 });
    expect(api.editMessageText).not.toHaveBeenCalled();
  });

  it.each(["message can't be deleted", 'not enough rights to delete a message'])(
    'не вдалося видалити (%s) — заміна тексту',
    async (d) => {
      const { client, api, deps, sleep } = setup([del(1)]);
      api.deleteMessage.mockRejectedValue(tgError(400, `Bad Request: ${d}`));
      await channelOnce(deps);
      expect(api.editMessageText).toHaveBeenCalledWith(
        '@nri_games',
        501,
        'Оголошення прибрано',
        expect.anything(),
      );
      expect(sleep).toHaveBeenCalledTimes(1);
      expect(client.channelSent).toHaveBeenCalledWith(1, { action: 'delete', messageId: 501 });
    },
  );

  it('заміна: уже замінено — успіх; не вдалася — звіт про невдачу', async () => {
    const { client, api, deps } = setup([del(1), del(2)]);
    api.deleteMessage.mockRejectedValue(tgError(400, "Bad Request: message can't be deleted"));
    api.editMessageText
      .mockRejectedValueOnce(tgError(400, 'Bad Request: message is not modified'))
      .mockRejectedValueOnce(tgError(400, "Bad Request: message can't be edited"));
    await channelOnce(deps);
    expect(client.channelSent.mock.calls).toEqual([[1, { action: 'delete', messageId: 501 }]]);
    expect(client.channelFailed).toHaveBeenCalledWith(2, {
      action: 'delete',
      retryable: false,
      error: "400: Bad Request: message can't be edited",
    });
  });

  it('429 — решта пачки звітується без спроби з тим самим retry_after', async () => {
    const { client, api, deps } = setup([item(1), edit(2)]);
    api.sendMessage.mockRejectedValue(tgError(429, 'Too Many Requests', { retry_after: 17 }));
    await channelOnce(deps);
    expect(api.editMessageText).not.toHaveBeenCalled();
    expect(client.channelFailed.mock.calls).toMatchObject([
      [1, { action: 'send', retryable: true, rateLimited: true, retryAfterSec: 17 }],
      [2, { action: 'edit', retryable: true, rateLimited: true, retryAfterSec: 17 }],
    ]);
  });

  it('канал недосяжний — решта пачки не стукає; у журналі ні назви, ні адреси каналу', async () => {
    const { client, api, log, deps } = setup([del(1), item(2)]);
    api.deleteMessage.mockRejectedValue(tgError(403, 'Forbidden: bot is not a member'));
    await channelOnce(deps);
    expect(api.editMessageText).not.toHaveBeenCalled();
    expect(api.sendMessage).not.toHaveBeenCalled();
    expect(client.channelFailed.mock.calls).toMatchObject([
      [1, { action: 'delete', retryable: true, channelUnreachable: true }],
      [2, { action: 'send', retryable: true, rateLimited: true, retryAfterSec: 900 }],
    ]);
    expect(JSON.stringify(log.mock.calls)).not.toContain('nri_games');
  });

  it('недосяжний старий канал не зупиняє завдань нового', async () => {
    const { client, api, deps } = setup([del(1), { ...item(2), chatId: '@new_channel' }, edit(3)]);
    api.deleteMessage.mockRejectedValue(tgError(403, 'Forbidden: bot is not a member'));
    await channelOnce(deps);
    expect(api.sendMessage).toHaveBeenCalledTimes(1);
    expect(api.editMessageText).not.toHaveBeenCalled();
    expect(client.channelSent).toHaveBeenCalledWith(2, {
      action: 'send',
      messageId: 77,
      kind: 'text',
    });
    expect(client.channelFailed).toHaveBeenLastCalledWith(
      3,
      expect.objectContaining({ rateLimited: true, error: 'channel unreachable' }),
    );
  });

  it('429: до кінця паузи нових завдань не бере, звіти — шле', async () => {
    const { client, api, deps, sleep } = setup([item(1)]);
    const state = newChannelState();
    api.sendMessage.mockRejectedValueOnce(tgError(429, 'Too Many Requests', { retry_after: 17 }));
    client.channelFailed.mockRejectedValueOnce(new BackendError(500));
    await channelOnce(deps, state);
    expect(await channelOnce(deps, state)).toBe(0);
    expect(client.claimChannel).toHaveBeenCalledTimes(1);
    expect(client.channelFailed).toHaveBeenCalledTimes(2);
    expect(state.unreported.size).toBe(0);
    await sleep(17_000);
    expect(await channelOnce(deps, state)).toBe(1);
  });

  it('429 без retry_after — типова пауза', async () => {
    const { client, api, deps } = setup([item(1)]);
    const state = newChannelState();
    api.sendMessage.mockRejectedValue(tgError(429, 'Too Many Requests'));
    await channelOnce(deps, state);
    expect(client.channelFailed).toHaveBeenCalledWith(
      1,
      expect.objectContaining({ retryAfterSec: 30 }),
    );
    expect(await channelOnce(deps, state)).toBe(0);
  });

  it('звіт про невдачу не дійшов — повторюється; невідома публікація вдруге не йде', async () => {
    const { client, api, deps } = setup([item(1)]);
    const state = newChannelState();
    api.sendMessage.mockRejectedValue(netError('ECONNRESET'));
    client.channelFailed.mockRejectedValueOnce(new BackendError(500));
    await channelOnce(deps, state);
    client.channelFailed.mockRejectedValueOnce(new BackendError(500));
    await channelOnce(deps, state); // видано знову, повтор звіту теж упав
    expect(api.sendMessage).toHaveBeenCalledTimes(1);
    expect(client.channelFailed).toHaveBeenCalledTimes(3);
    expect(client.channelFailed).toHaveBeenLastCalledWith(
      1,
      expect.objectContaining({ uncertain: true }),
    );
    expect(state.unreported.size).toBe(0);
  });

  it('звіт про публікацію не дійшов: не публікує вдруге, а звітує', async () => {
    const { client, api, deps } = setup([item(1)]);
    const state = newChannelState();
    client.channelSent.mockRejectedValueOnce(new BackendError(500));
    await channelOnce(deps, state);
    client.channelSent.mockRejectedValueOnce(new BackendError(503));
    await channelOnce(deps, state); // видано знову (лок сплив), повтор звіту теж упав
    expect(api.sendMessage).toHaveBeenCalledTimes(1);
    expect(client.channelSent).toHaveBeenCalledTimes(3);
    expect(client.channelSent).toHaveBeenLastCalledWith(1, {
      action: 'send',
      messageId: 77,
      kind: 'text',
    });
    expect(state.unreported.size).toBe(0);
  });

  it('незвітована публікація важливіша за пропуск решти пачки', async () => {
    const { client, api, deps } = setup([edit(2), item(1)]);
    const state = newChannelState();
    state.unreported.set(1, { sent: { action: 'send', messageId: 77, kind: 'text' } });
    client.channelSent.mockRejectedValueOnce(new BackendError(500));
    api.editMessageText.mockRejectedValue(tgError(429, 'Too Many Requests', { retry_after: 5 }));
    await channelOnce(deps, state);
    expect(client.channelFailed.mock.calls.map((c) => (c as unknown[])[0])).toEqual([2]);
    expect(client.channelSent).toHaveBeenLastCalledWith(1, {
      action: 'send',
      messageId: 77,
      kind: 'text',
    });
    expect(api.sendMessage).not.toHaveBeenCalled();
  });

  it('зупинка під час повтору звітів: решти звітів і нових завдань цикл не бере', async () => {
    const { client, deps } = setup([item(9)]);
    const state = newChannelState();
    for (const id of [1, 2]) state.unreported.set(id, { sent: { action: 'send', messageId: id } });
    client.channelSent.mockImplementation(async () => {
      state.stopping = true;
      return undefined;
    });
    expect(await channelOnce(deps, state)).toBe(0);
    expect(client.channelSent).toHaveBeenCalledTimes(1);
    expect(client.claimChannel).not.toHaveBeenCalled();
    expect([...state.unreported.keys()]).toEqual([2]);
  });

  it('незвітоване видалення не заважає новій публікації', async () => {
    const { api, client, deps } = setup([item(1)]);
    const state = newChannelState();
    state.unreported.set(1, { sent: { action: 'delete', messageId: 5 } });
    client.channelSent.mockRejectedValueOnce(new BackendError(500));
    await channelOnce(deps, state);
    expect(api.sendMessage).toHaveBeenCalledTimes(1);
    expect(client.channelSent).toHaveBeenLastCalledWith(1, {
      action: 'send',
      messageId: 77,
      kind: 'text',
    });
    expect(state.unreported.size).toBe(0);
  });

  it('гри вже немає (404 на звіт) — не повторює', async () => {
    const { client, deps } = setup([item(1)]);
    const state = newChannelState();
    client.channelSent.mockRejectedValue(new BackendError(404));
    await channelOnce(deps, state);
    expect(state.unreported.size).toBe(0);
  });

  it('збій звіту про невдачу не зупиняє пачку', async () => {
    const { client, api, deps } = setup([item(1), item(2)]);
    api.sendMessage.mockRejectedValueOnce(tgError(502, 'Bad Gateway'));
    client.channelFailed.mockRejectedValue(new BackendError(500));
    await channelOnce(deps);
    expect(client.channelSent).toHaveBeenCalledWith(2, {
      action: 'send',
      messageId: 77,
      kind: 'text',
    });
  });

  it('зупинка бота: решта пачки повертається без спроби', async () => {
    const { client, api, deps } = setup([item(1), item(2)]);
    const state = newChannelState();
    api.sendMessage.mockImplementation(async () => {
      state.stopping = true;
      return { message_id: 77 };
    });
    await channelOnce(deps, state);
    expect(api.sendMessage).toHaveBeenCalledTimes(1);
    expect(client.channelFailed).toHaveBeenCalledWith(2, {
      action: 'send',
      retryable: true,
      rateLimited: true,
      error: 'stopping',
    });
  });
});

describe('classifyChannelError', () => {
  it.each([
    [400, 'Bad Request: chat not found'],
    [400, 'Bad Request: need administrator rights in the channel chat'],
    [400, 'Bad Request: CHAT_ADMIN_REQUIRED'],
    [403, 'Forbidden: bot was kicked from the channel chat'],
    [401, 'Unauthorized'],
  ])('%i %s — канал недосяжний, з повтором', (code, d) => {
    expect(classifyChannelError(tgError(code, d), 'send')).toMatchObject({
      retryable: true,
      channelUnreachable: true,
    });
  });

  it('5xx: публікація — uncertain, правка — повтор', () => {
    expect(classifyChannelError(tgError(502, 'Bad Gateway'), 'send').uncertain).toBe(true);
    expect(classifyChannelError(tgError(502, 'Bad Gateway'), 'edit')).toEqual({
      action: 'edit',
      retryable: true,
      error: '502: Bad Gateway',
    });
  });

  it('інші 400 — без повтору; 5xx — з повтором', () => {
    expect(classifyChannelError(tgError(400, 'message is too long'), 'send')).toMatchObject({
      retryable: false,
    });
    expect(classifyChannelError(tgError(500, 'oops'), 'edit')).toMatchObject({ retryable: true });
  });

  it('мережа: публікація без відповіді — uncertain; точно не дійшло чи правка — повтор', () => {
    expect(classifyChannelError(netError('ECONNRESET'), 'send')).toEqual({
      action: 'send',
      retryable: true,
      uncertain: true,
      error: 'network error',
    });
    expect(classifyChannelError(netError(), 'send').uncertain).toBe(true);
    expect(classifyChannelError(netError('ENOTFOUND'), 'send').uncertain).toBeUndefined();
    expect(classifyChannelError(netError('ECONNRESET'), 'edit').uncertain).toBeUndefined();
  });
});

describe('startChannelLoop', () => {
  it('опитує кожні 10 с; старий бекенд (404) — тихо й раз на 10 хв, далі — як завжди', async () => {
    vi.useFakeTimers();
    const { client, log, deps } = setup([]);
    const loop = startChannelLoop(deps);
    await vi.advanceTimersByTimeAsync(CHANNEL_POLL_EVERY_MS);
    expect(client.claimChannel).toHaveBeenCalledTimes(1);
    client.claimChannel.mockRejectedValueOnce(new BackendError(404));
    await vi.advanceTimersByTimeAsync(CHANNEL_POLL_EVERY_MS);
    expect(client.claimChannel).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(CHANNEL_UNSUPPORTED_EVERY_MS - 1000);
    expect(client.claimChannel).toHaveBeenCalledTimes(2);
    expect(log).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000 + CHANNEL_POLL_EVERY_MS);
    expect(client.claimChannel).toHaveBeenCalledTimes(4);
    await loop.stop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(client.claimChannel).toHaveBeenCalledTimes(4);
  });

  it('помилка бекенду — лише журнал, цикл триває', async () => {
    const { client, log, deps } = setup([]);
    const loop = startChannelLoop(deps);
    client.claimChannel.mockRejectedValueOnce(new BackendError(500));
    await loop.tick();
    expect(log).toHaveBeenCalledWith('channel poll failed (backend responded 500)');
    await loop.tick();
    expect(client.claimChannel).toHaveBeenCalledTimes(2);
    await loop.stop();
  });

  it('зупинка дозвітовує, але не довше за межу', async () => {
    vi.useFakeTimers();
    const { client, deps } = setup([item(1)]);
    const loop = startChannelLoop(deps);
    client.channelSent.mockRejectedValueOnce(new BackendError(500));
    await loop.tick();
    client.channelSent.mockImplementation(() => new Promise(() => {}));
    let stopped = false;
    const stop = loop.stop().then(() => (stopped = true));
    await vi.advanceTimersByTimeAsync(CHANNEL_STOP_FLUSH_MS - 1);
    expect(client.channelSent).toHaveBeenCalledTimes(2);
    expect(stopped).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await stop;
    expect(stopped).toBe(true);
  });

  it('зупинка не чекає завислого циклу довше за межу', async () => {
    vi.useFakeTimers();
    const { client, deps } = setup([]);
    client.claimChannel.mockImplementation(() => new Promise(() => {}));
    const loop = startChannelLoop(deps);
    void loop.tick();
    await vi.advanceTimersByTimeAsync(0);
    let stopped = false;
    void loop.stop().then(() => (stopped = true));
    await vi.advanceTimersByTimeAsync(CHANNEL_STOP_CYCLE_MS - 1);
    expect(stopped).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(stopped).toBe(true);
  });

  it('завислий канал не тримає особистої доставки', async () => {
    const { api, deps } = setup([item(1)]);
    let release = (): void => {};
    api.sendMessage.mockImplementation(
      () => new Promise((r) => (release = () => r({ message_id: 1 }))),
    );
    const loop = startChannelLoop(deps);
    const channel = loop.tick();
    const personal = {
      claimOutbox: vi.fn(async () => []),
      markSent: vi.fn(),
      markFailed: vi.fn(),
    };
    const poller = startPoller({
      client: personal,
      api: { sendMessage: vi.fn() },
      render: () => ({ text: '', keyboard: undefined }),
    });
    await poller.tick();
    expect(personal.claimOutbox).toHaveBeenCalled();
    await poller.stop();
    release();
    await channel;
    await loop.stop();
  });
});

describe('createBackendClient — канал', () => {
  const ok = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

  it('маршрути, ключ і тіло', async () => {
    const fetchImpl = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () =>
      ok({ items: [item(1)] }),
    );
    const c = createBackendClient('http://b/api/internal/', 'key', fetchImpl as typeof fetch);
    expect(await c.claimChannel(3)).toEqual([item(1)]);
    await c.channelSent(1, { action: 'send', messageId: 5 });
    await c.channelFailed(1, { action: 'send', retryable: true });
    expect(fetchImpl.mock.calls.map(([url, init]) => [url, init?.body])).toEqual([
      ['http://b/api/internal/telegram/channel/claim', '{"limit":3}'],
      ['http://b/api/internal/telegram/channel/1/sent', '{"action":"send","messageId":5}'],
      ['http://b/api/internal/telegram/channel/1/failed', '{"action":"send","retryable":true}'],
    ]);
    expect(fetchImpl.mock.calls[0]![1]!.headers).toMatchObject({ 'x-internal-key': 'key' });
  });

  it('404 → BackendError', async () => {
    const c = createBackendClient('http://b', 'k', (async () => ok({}, 404)) as typeof fetch);
    await expect(c.claimChannel(3)).rejects.toMatchObject({ status: 404 });
  });
});

describe('допис-картинка', () => {
  const image = Buffer.from('png').toString('base64');
  const linked = {
    text: 'Гра\n\nДеталі — на сайті',
    offset: 5,
    length: 16,
    url: 'https://x.example/g',
  };
  const entities = [{ type: 'text_link', offset: 5, length: 16, url: 'https://x.example/g' }];

  it('публікація — картка з підписом і посиланням; звіт «photo»', async () => {
    const { api, client, deps } = setup([item(1, { kind: 'photo', image, linked })]);
    await channelOnce(deps);
    expect(api.sendMessage).not.toHaveBeenCalled();
    const [chat, photo, other] = api.sendPhoto.mock.calls[0] as unknown as [
      string,
      unknown,
      unknown,
    ];
    expect(chat).toBe('@nri_games');
    expect(photo).toBeInstanceOf(InputFile);
    expect(other).toEqual({ caption: linked.text, caption_entities: entities });
    expect(client.channelSent).toHaveBeenCalledWith(1, {
      action: 'send',
      messageId: 88,
      kind: 'photo',
    });
  });

  it('без картинки в завданні — текстом, звіт «text»', async () => {
    const { api, client, deps } = setup([item(1, { kind: 'photo' })]);
    await channelOnce(deps);
    expect(api.sendPhoto).not.toHaveBeenCalled();
    expect(client.channelSent).toHaveBeenCalledWith(1, {
      action: 'send',
      messageId: 77,
      kind: 'text',
    });
  });

  it('правка: нова картка разом із підписом; без картки — лише підпис; текстовий — як раніше', async () => {
    const { api, deps } = setup([
      item(1, { action: 'edit', messageId: 501, kind: 'photo', image, linked }),
      item(2, { action: 'edit', messageId: 502, kind: 'photo', text: 'Набір закрито' }),
      item(3, { action: 'edit', messageId: 503, kind: 'text' }),
    ]);
    await channelOnce(deps);
    const [chat, id, media] = api.editMessageMedia.mock.calls[0] as unknown as [
      string,
      number,
      { type: string; caption: string },
    ];
    expect([chat, id, media.type, media.caption]).toEqual([
      '@nri_games',
      501,
      'photo',
      linked.text,
    ]);
    expect(api.editMessageCaption).toHaveBeenCalledWith('@nri_games', 502, {
      caption: 'Набір закрито',
    });
    expect(api.editMessageText).toHaveBeenCalledTimes(1);
  });

  it('видалити не вдалося — картинка «Оголошення прибрано» замість картки гри', async () => {
    const { api, client, deps } = setup([
      item(1, {
        action: 'delete',
        messageId: 501,
        kind: 'photo',
        image,
        text: 'Оголошення прибрано',
      }),
    ]);
    api.deleteMessage.mockRejectedValueOnce(
      new GrammyError(
        'x',
        { ok: false, error_code: 400, description: "message can't be deleted" },
        'deleteMessage',
        {},
      ),
    );
    await channelOnce(deps);
    const [, , media] = api.editMessageMedia.mock.calls[0] as unknown as [
      string,
      number,
      { caption: string },
    ];
    expect(media.caption).toBe('Оголошення прибрано');
    expect(api.editMessageText).not.toHaveBeenCalled();
    expect(client.channelSent).toHaveBeenCalledWith(1, { action: 'delete', messageId: 501 });
  });
});
