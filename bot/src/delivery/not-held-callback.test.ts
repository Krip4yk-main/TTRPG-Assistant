import { describe, expect, it, vi } from 'vitest';
import { makeT } from '../i18n/t.js';
import { encodeCallback, parseCallback } from './callback-data.js';
import { handleCallback } from './callbacks.js';
import { renderNotification } from './render.js';

const t = makeT();
const opts = { siteUrl: 'https://example.test', timeZone: 'Europe/Kyiv' };
const params = {
  gameId: 7,
  gameTitle: 'Срібна гавань',
  sessionId: 3,
  startsAt: '2026-12-14T17:00:00.000Z',
};

function setup(data: string) {
  const ctx = {
    callbackQuery: { data, from: { id: 777 }, message: { text: 'Текст', reply_markup: undefined } },
    answerCallbackQuery: vi.fn(async () => true),
    editMessageText: vi.fn(async () => true),
    editMessageReplyMarkup: vi.fn(async () => true),
  };
  const client = { telegramAction: vi.fn(async () => ({ ok: true, result: 'not_held' }) as const) };
  return { ctx, client };
}
type Markup = { reply_markup: { inline_keyboard: { callback_data: string }[][] } };
const keyboard = (ctx: ReturnType<typeof setup>['ctx']) =>
  (
    ((ctx.editMessageReplyMarkup.mock.calls[0] as unknown[] | undefined)?.[0] ??
      (ctx.editMessageText.mock.calls[0] as unknown[])[1]) as Markup
  ).reply_markup.inline_keyboard
    .flat()
    .map((b) => b.callback_data);

describe('«Не відбулася» (План 80)', () => {
  it('callback_data: h:<sessionId>:y|ok|no', () => {
    expect(encodeCallback({ action: 'not_held', sessionId: 3 })).toBe('h:3:y');
    expect(parseCallback('h:3:y')).toEqual({ action: 'not_held', id: 3, step: 'ask' });
    expect(parseCallback('h:3:ok')).toEqual({ action: 'not_held', id: 3, step: 'confirm' });
    expect(parseCallback('h:3:no')).toEqual({ action: 'not_held', id: 3, step: 'back' });
    expect(parseCallback('h:3:w')).toBeNull();
  });

  it('the first tap only asks, «no» returns the button, «yes» acts', async () => {
    const ask = setup('h:3:y');
    await handleCallback(ask.ctx, ask.client, t);
    expect(ask.client.telegramAction).not.toHaveBeenCalled();
    expect(keyboard(ask.ctx)).toEqual(['h:3:ok', 'h:3:no']);
    const back = setup('h:3:no');
    await handleCallback(back.ctx, back.client, t);
    expect(back.client.telegramAction).not.toHaveBeenCalled();
    expect(keyboard(back.ctx)).toEqual(['h:3:y']);
    const yes = setup('h:3:ok');
    await handleCallback(yes.ctx, yes.client, t);
    expect(yes.client.telegramAction).toHaveBeenCalledWith({
      telegramId: 777,
      action: 'not_held',
      id: 3,
    });
    expect(keyboard(yes.ctx)).toEqual([]);
  });

  it('no message text (an old message) — the question still appears; too late — its own answer', async () => {
    const old = setup('h:3:y');
    old.ctx.callbackQuery.message = {} as never;
    await handleCallback(old.ctx, old.client, t);
    expect(keyboard(old.ctx)).toEqual(['h:3:ok', 'h:3:no']);
    const late = setup('h:3:ok');
    late.client.telegramAction.mockResolvedValueOnce({
      ok: false,
      code: 'SESSION_INVALID_STATE',
    } as never);
    await handleCallback(late.ctx, late.client, t);
    expect(late.ctx.answerCallbackQuery).toHaveBeenCalledWith({
      text: t('actions.errors.NOT_HELD_LATE'),
    });
  });

  it('texts: automation to the GM, cancellation to players without a raw code', () => {
    const r = renderNotification(
      'game.auto_finished',
      params,
      [{ action: 'not_held', sessionId: 3 }],
      opts,
    );
    expect(r.text).toContain('завершилася сама');
    expect(r.text).toContain('https://example.test/games/7?session=3');
    expect(r.keyboard!.flat().map((b) => b.text)).toEqual(['❌ Не відбулася']);
    const open = renderNotification('game.auto_started', { ...params, recruit: true }, null, opts);
    expect(open.text).toContain('набір триває');
    const off = renderNotification(
      'session.cancelled',
      { ...params, reason: 'not_held' },
      null,
      opts,
    );
    expect(off.text).toContain('не відбулася');
    expect(off.text).not.toContain('not_held');
  });
});
