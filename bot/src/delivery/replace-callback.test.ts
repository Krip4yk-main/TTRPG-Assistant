import { describe, expect, it } from 'vitest';
import type { TelegramButton } from '@nri/shared';
import { encodeCallback, parseCallback } from './callback-data.js';
import { renderNotification } from './render.js';

describe('Заміна (План 74): кнопки запрошення', () => {
  const buttons: TelegramButton[] = (['want', 'no', 'stop'] as const).map((value) => ({
    action: 'replace',
    inviteId: 42,
    value,
  }));

  it('callback_data round-trips: z:<inviteId>:w|n|s', () => {
    expect(buttons.map(encodeCallback)).toEqual(['z:42:w', 'z:42:n', 'z:42:s']);
    expect(parseCallback('z:42:w')).toEqual({ action: 'replace', id: 42, value: 'want' });
    expect(parseCallback('z:42:s')).toEqual({ action: 'replace', id: 42, value: 'stop' });
    expect(parseCallback('z:42:y')).toBeNull();
    expect(parseCallback('z:0:w')).toBeNull();
  });

  it('message names the GM, the game and the time; three buttons in one row', () => {
    const r = renderNotification(
      'session.replacement_call',
      {
        gameId: 7,
        gameTitle: 'Тиша в обсерваторії',
        sessionId: 3,
        startsAt: '2026-12-10T17:00:00.000Z',
        replacementInviteId: 42,
        actor: { publicId: 'abc', nickname: 'Ворон' },
      },
      buttons,
      { siteUrl: 'https://example.test', timeZone: 'Europe/Kyiv' },
    );
    expect(r.text).toContain('Ворон шукає заміну');
    expect(r.text).toContain('«Тиша в обсерваторії»');
    expect(r.text).toContain('https://example.test/games/7');
    const flat = r.keyboard!.flat();
    expect(flat.map((b) => b.text)).toEqual(['🙋 Хочу', 'Ні, дякую', '🔕 Більше не кликати']);
    expect(flat.map((b) => b.callback_data)).toEqual(['z:42:w', 'z:42:n', 'z:42:s']);
  });
});
