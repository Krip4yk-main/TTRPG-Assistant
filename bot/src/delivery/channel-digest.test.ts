import { describe, expect, it, vi } from 'vitest';
import { GrammyError } from 'grammy';
import type { ChannelDigestItem } from '@nri/shared';
import { BackendError } from '../api/backend-client.js';
import { type DigestDeps, digestOnce, type DigestState } from './channel-digest.js';

const item: ChannelDigestItem = {
  week: '2026-12-14',
  chatId: '@nri_games',
  caption: 'Відкриті ігри на тиждень',
  entities: [{ type: 'text_link', offset: 0, length: 7, url: 'https://x.example/games' }],
  image: Buffer.from('png').toString('base64'),
};

function deps(over: Partial<DigestDeps['client']> = {}, send?: DigestDeps['api']['sendPhoto']) {
  const client = {
    claimChannelDigest: vi.fn(async () => item as ChannelDigestItem | null),
    channelDigestSent: vi.fn(async () => undefined),
    channelDigestFailed: vi.fn(async () => undefined),
    ...over,
  };
  const api = {
    sendPhoto: vi.fn(send ?? (async () => ({ message_id: 77 }))),
    sendMessage: vi.fn(async () => ({ message_id: 88 })),
  };
  return { client, api, log: () => undefined };
}
const fresh = (): DigestState => ({ unreported: null });

const tgError = (code: number, description: string) =>
  new GrammyError('x', { ok: false, error_code: code, description }, 'sendPhoto', {});

describe('weekly digest in the bot', () => {
  it('nothing to post — no call to Telegram', async () => {
    const d = deps({ claimChannelDigest: vi.fn(async () => null) });
    expect(await digestOnce(d, fresh())).toBe(false);
    expect(d.api.sendPhoto).not.toHaveBeenCalled();
  });

  it('posts the picture with the caption and links, reports the message', async () => {
    const d = deps();
    expect(await digestOnce(d, fresh())).toBe(true);
    const [chat, , other] = d.api.sendPhoto.mock.calls[0]!;
    expect(chat).toBe('@nri_games');
    expect(other).toEqual({ caption: item.caption, caption_entities: item.entities });
    expect(d.client.channelDigestSent).toHaveBeenCalledWith('2026-12-14', 77, 'digest');
  });

  it('a clear Telegram error — retryable report; an unclear one — uncertain (no repeat)', async () => {
    const d = deps({}, async () => {
      throw tgError(400, 'Bad Request: wrong file');
    });
    await digestOnce(d, fresh());
    expect(d.client.channelDigestFailed).toHaveBeenCalledWith(
      '2026-12-14',
      expect.objectContaining({ retryable: false }),
      'digest',
    );
    const e = deps({}, async () => {
      throw tgError(502, 'Bad Gateway');
    });
    await digestOnce(e, fresh());
    expect(e.client.channelDigestFailed).toHaveBeenCalledWith(
      '2026-12-14',
      expect.objectContaining({ uncertain: true }),
      'digest',
    );
  });

  it('posted but the report failed — next time only the report, not a second post', async () => {
    const sent = vi
      .fn(async () => undefined)
      .mockRejectedValueOnce(new BackendError(503))
      .mockResolvedValue(undefined);
    const state = fresh();
    const claim = vi.fn(async (): Promise<ChannelDigestItem | null> => item);
    const d = deps({ channelDigestSent: sent, claimChannelDigest: claim });
    await expect(digestOnce(d, state)).rejects.toThrow();
    expect(state.unreported).toEqual({ week: '2026-12-14', messageId: 77 });
    claim.mockResolvedValueOnce(null);
    await digestOnce(d, state);
    expect(d.api.sendPhoto).toHaveBeenCalledTimes(1);
    expect(sent).toHaveBeenLastCalledWith('2026-12-14', 77, 'digest');
    expect(state.unreported).toBeNull();
  });

  it('poster: a text message without link previews, reported to the poster routes', async () => {
    const poster: ChannelDigestItem = {
      week: '2026-12-14',
      chatId: '@nri_games',
      caption: 'Афіша партнерів на тиждень',
      entities: [{ type: 'text_link', offset: 0, length: 5, url: 'https://x.example/poster' }],
    };
    const d = {
      ...deps({ claimChannelDigest: vi.fn(async () => poster) }),
      kind: 'poster' as const,
    };
    expect(await digestOnce(d, fresh())).toBe(true);
    expect(d.client.claimChannelDigest).toHaveBeenCalledWith('poster');
    expect(d.api.sendPhoto).not.toHaveBeenCalled();
    expect(d.api.sendMessage).toHaveBeenCalledWith('@nri_games', poster.caption, {
      entities: poster.entities,
      link_preview_options: { is_disabled: true },
    });
    expect(d.client.channelDigestSent).toHaveBeenCalledWith('2026-12-14', 88, 'poster');
  });
});
