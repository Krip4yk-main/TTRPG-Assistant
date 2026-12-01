import type { GameChannelPostDto } from '@nri/shared';
import uk from '../../../../assets/i18n/uk.json';
import {
  channelPostView,
  type ChannelPostContext,
  type ChannelPostGame,
} from './channel-post-view';

const URL = 'https://t.me/nri_games/12';
const PREFIX = 'games.details.channelPost.state.';

const game = (over: Partial<ChannelPostGame> = {}): ChannelPostGame => ({
  status: 'recruiting',
  ageRating: 'none',
  freeSlots: 2,
  closedByAdmin: false,
  showInChannel: true,
  channelPost: null,
  ...over,
});
const post = (state: string, reason?: string, url: string | null = null) => ({
  channelPost: { state, url, ...(reason ? { reason } : {}) } as GameChannelPostDto,
});
const ctx = (over: Partial<ChannelPostContext> = {}): ChannelPostContext => ({
  accepting: true,
  channelEnabled: true,
  channelUrl: 'https://t.me/nri_games',
  ...over,
});
/** Короткий ключ і тон; текст у словнику є. */
const shown = (g: Partial<ChannelPostGame>, c: Partial<ChannelPostContext> = {}) => {
  const v = channelPostView(game(g), ctx(c));
  if (!v) return null;
  const text = v.key.split('.').reduce<unknown>((n, k) => (n as Record<string, unknown>)?.[k], uk);
  expect(typeof text, v.key).toBe('string');
  return `${v.key.slice(PREFIX.length)}:${v.tone}`;
};

describe('channelPostView', () => {
  it.each([
    ['pending', undefined, 'pending.other:soft'],
    ['pending', 'limit', 'pending.limit:soft'],
    ['pending', 'future', 'pending.other:soft'],
    ['posted', undefined, 'posted:plain'],
    ['removing', undefined, 'removing.other:soft'],
    ['removing', 'links', 'removing.links:soft'],
    ['removing', 'text', 'removing.text:soft'],
    ['blocked', 'links', 'blocked.links:alert'],
    ['blocked', 'text', 'blocked.text:alert'],
    ['blocked', undefined, 'blocked.other:alert'],
    ['failed', undefined, 'failed.other:alert'],
    ['failed', 'future', 'failed.other:alert'],
    ['failed', 'unknown', 'failed.unknown:alert'],
    ['future', undefined, 'other:plain'],
  ])('%s / %s → %s', (state, reason, expected) => {
    expect(shown(post(state, reason))).toBe(expected);
  });

  it('a link in the title of a game with an age mark: only the title is named', () => {
    expect(shown({ ...post('blocked', 'links'), ageRating: '18+' })).toBe(
      'blocked.linksTitle:alert',
    );
    expect(shown({ ...post('removing', 'links'), ageRating: '16+' })).toBe(
      'removing.linksTitle:soft',
    );
  });

  it('failed: publishing, updating and removing have their own texts', () => {
    const failed = post('failed', 'error', URL);
    expect(shown(post('failed', 'error'))).toBe('failed.publish:alert');
    expect(shown(failed)).toBe('failed.update:alert');
    expect(shown({ ...failed, showInChannel: false })).toBe('failed.remove:alert');
    expect(shown({ ...failed, ageRating: '16+' })).toBe('failed.update:alert');
    expect(shown({ ...failed, ageRating: '16+' }, { accepting: false })).toBe(
      'failed.remove:alert',
    );
    expect(shown({ ...failed, closedByAdmin: true })).toBe('failed.remove:alert');
  });

  it('the toggle advice only when nothing was certainly published and it can be toggled', () => {
    const failed = post('failed', 'error');
    for (const c of [
      { channelUrl: null },
      { channelUrl: 'https://t.me/+invite' },
      { channelEnabled: null },
      { channelEnabled: false },
    ]) {
      expect(shown(failed, c)).toBe('failed.publishOrUpdate:alert');
    }
    expect(shown({ ...failed, status: 'finished' })).toBe('failed.publishOrUpdate:alert');
    const advising = Object.entries(uk.games.details.channelPost.state.failed)
      .filter(([, text]) => text.includes('зніміть галочку'))
      .map(([k]) => k);
    expect(advising).toEqual(['publish', 'unknown']);
  });

  it('the unknown outcome: visible with the consent off, no advice on a closed game', () => {
    const unknown = post('failed', 'unknown');
    expect(shown({ ...unknown, showInChannel: false })).toBe('failed.unknownOff:alert');
    expect(shown({ ...unknown, status: 'cancelled' })).toBe('failed.unknownClosed:alert');
  });

  it('posted right after the consent is withdrawn is being removed', () => {
    expect(shown({ ...post('posted', undefined, URL), showInChannel: false })).toBe(
      'removing.other:soft',
    );
  });

  it.each([
    [{ ageRating: '16+' }, {}, 'empty.other:soft'],
    [{ ageRating: '18+', status: 'paused' }, { accepting: false }, 'empty.paused:soft'],
    [{ status: 'draft' }, {}, 'empty.draft:soft'],
    [{ status: 'paused' }, { accepting: false }, 'empty.paused:soft'],
    [{ status: 'finished' }, { accepting: false }, 'empty.closed:soft'],
    [{ status: 'cancelled' }, { accepting: false }, 'empty.closed:soft'],
    [{ status: 'started' }, { accepting: false }, 'empty.notAccepting:soft'],
    [{ freeSlots: 0 }, {}, 'empty.full:soft'],
    [{}, {}, 'empty.other:soft'],
  ] as const)('consent on, nothing posted %j → why', (g, c, expected) => {
    expect(shown(g, c)).toBe(expected);
  });

  it('nothing without the consent and a post, from an old server or without the channel', () => {
    expect(shown({ showInChannel: false })).toBeNull();
    expect(shown({ showInChannel: undefined, channelPost: undefined })).toBeNull();
    expect(shown({ unlisted: true })).toBeNull();
    expect(shown({ unlisted: true, ...post('posted') })).toBe('removing.other:soft');
    expect(shown({}, { channelEnabled: false })).toBeNull();
    expect(shown({}, { channelEnabled: null })).toBeNull();
  });

  it('the link is given in every state that has one', () => {
    for (const state of ['pending', 'posted', 'removing', 'failed', 'future']) {
      expect(channelPostView(game(post(state, undefined, URL)), ctx())!.url).toBe(URL);
    }
    expect(channelPostView(game(post('posted')), ctx())!.url).toBeNull();
  });

  it('the channel switched off freezes the post; not for a blocked text or an unknown post', () => {
    const frozen = (g: Partial<ChannelPostGame>, channelEnabled: boolean | null) =>
      channelPostView(game(g), ctx({ channelEnabled }))!.frozen;
    expect(frozen(post('posted'), false)).toBe(true);
    expect(frozen(post('removing'), false)).toBe(true);
    expect(frozen(post('posted'), null)).toBe(false);
    expect(frozen(post('posted'), true)).toBe(false);
    expect(frozen(post('blocked', 'links'), false)).toBe(false);
    expect(frozen(post('failed', 'unknown'), false)).toBe(false);
  });

  it('«Remove» only on a closed game with the consent and a post the bot can manage', () => {
    const can = (g: Partial<ChannelPostGame>) => channelPostView(game(g), ctx())?.canRemove;
    for (const status of ['finished', 'cancelled'] as const) {
      expect(can({ ...post('posted'), status })).toBe(true);
      expect(can({ ...post('failed', 'error'), status })).toBe(true);
      expect(can({ ...post('failed', 'unknown'), status })).toBe(false);
      expect(can({ ...post('removing'), status })).toBe(false);
      expect(can({ ...post('posted'), status, showInChannel: false })).toBe(false);
      expect(can({ status })).toBe(false);
    }
    for (const status of ['draft', 'recruiting', 'started', 'paused'] as const) {
      expect(can({ ...post('posted'), status })).toBe(false);
    }
  });
});
