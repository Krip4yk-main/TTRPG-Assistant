import { describe, expect, it, vi } from 'vitest';
import { makeT } from './i18n/t.js';
import uk from './i18n/uk.json' with { type: 'json' };
import {
  botLinks,
  commandReply,
  gamesReply,
  menuCommands,
  setupProfile,
  withSource,
  type ProfileApi,
} from './profile.js';

const t = makeT();
const withChannel = botLinks('https://nri.example/', 'https://t.me/nri_games');
const noChannel = botLinks('https://nri.example', undefined);

const buttons = (r: ReturnType<typeof commandReply>) =>
  r.other.reply_markup?.inline_keyboard.flat() ?? [];

describe('посилання бота', () => {
  it('сайт — з міткою utm_source=bot, без подвійного «/»; канал — як задано', () => {
    expect(withChannel).toEqual({
      site: 'https://nri.example/?utm_source=bot',
      games: 'https://nri.example/games?utm_source=bot',
      newcomers: 'https://nri.example/newcomers?utm_source=bot',
      time: 'https://nri.example/time?utm_source=bot',
      account: 'https://nri.example/account?utm_source=bot',
      notifications: 'https://nri.example/settings/notifications?utm_source=bot',
      channel: 'https://t.me/nri_games',
    });
    expect(noChannel.channel).toBeNull();
  });

  it('withSource зберігає наявні параметри й замінює стару мітку', () => {
    expect(withSource('https://a.example/games?city=Lviv&utm_source=x', 'bot')).toBe(
      'https://a.example/games?city=Lviv&utm_source=bot',
    );
  });
});

describe('команди меню', () => {
  it('без каналу — без /channel', () => {
    expect(menuCommands(withChannel)).toEqual(['games', 'newcomers', 'time', 'channel', 'help']);
    expect(menuCommands(noChannel)).toEqual(['games', 'newcomers', 'time', 'help']);
  });

  it.each([
    ['games', 'https://nri.example/games?utm_source=bot'],
    ['newcomers', 'https://nri.example/newcomers?utm_source=bot'],
    ['time', 'https://nri.example/time?utm_source=bot'],
    ['channel', 'https://t.me/nri_games'],
  ] as const)('/%s — речення й кнопка на %s, без прев’ю', (command, url) => {
    const r = commandReply(command, withChannel, t);
    expect(r.text).toBe(uk.commands[command].reply);
    expect(buttons(r).map((b) => b.url)).toEqual([url]);
    expect(r.other.link_preview_options).toEqual({ is_disabled: true });
  });

  it('/help згадує /channel лише тоді, коли канал є', () => {
    expect(commandReply('help', withChannel, t).text).toContain('/channel');
    expect(commandReply('help', noChannel, t).text).not.toContain('/channel');
    expect(buttons(commandReply('help', noChannel, t)).map((b) => b.url)).toEqual([
      'https://nri.example/?utm_source=bot',
      'https://nri.example/account?utm_source=bot',
    ]);
  });

  it('/channel без каналу (стара підказка в чаті) — веде на ігри', () => {
    const r = commandReply('channel', noChannel, t);
    expect(r.text).toBe(uk.commands.channel.none);
    expect(buttons(r).map((b) => b.url)).toEqual(['https://nri.example/games?utm_source=bot']);
  });

  it('усі тексти вкладаються в межі Telegram', () => {
    const site = 'ttrpg-assistant.com';
    expect(t('profile.description', { site }).length).toBeLessThanOrEqual(512);
    expect(t('profile.short', { site }).length).toBeLessThanOrEqual(120);
    for (const c of menuCommands(withChannel)) {
      const d = t(`commands.${c}.menu`);
      expect(d.length).toBeGreaterThanOrEqual(3);
      expect(d.length).toBeLessThanOrEqual(256);
    }
  });
});

describe('setupProfile', () => {
  const api = () => ({
    setMyDescription: vi.fn(async () => true),
    setMyShortDescription: vi.fn(async () => true),
    setMyCommands: vi.fn(async () => true),
  });

  it('опис і короткий опис — з доменом сайту; меню — команди з підписами', async () => {
    const a = api();
    await setupProfile(a, withChannel, t);
    expect(a.setMyDescription).toHaveBeenCalledWith(
      uk.profile.description.replace('{site}', 'nri.example'),
    );
    expect(a.setMyShortDescription).toHaveBeenCalledWith(
      uk.profile.short.replace('{site}', 'nri.example'),
    );
    expect(a.setMyCommands).toHaveBeenCalledWith([
      { command: 'games', description: uk.commands.games.menu },
      { command: 'newcomers', description: uk.commands.newcomers.menu },
      { command: 'time', description: uk.commands.time.menu },
      { command: 'channel', description: uk.commands.channel.menu },
      { command: 'help', description: uk.commands.help.menu },
    ]);
  });

  it('збій одного кроку не зупиняє решту й не кидає', async () => {
    const a: ProfileApi & ReturnType<typeof api> = api();
    a.setMyDescription.mockRejectedValueOnce(new Error('429'));
    await expect(setupProfile(a, noChannel, t)).resolves.toBeUndefined();
    expect(a.setMyShortDescription).toHaveBeenCalled();
    expect(a.setMyCommands).toHaveBeenCalled();
  });
});

describe('/games', () => {
  const g = (id: number, title: string) => ({
    id,
    title,
    description: 'D&D 5e · Онлайн',
    text: '',
    url: `https://x.example/games/${id}?utm_source=tg_inline`,
    thumbUrl: null,
  });

  it('nearest games: a line and a button each (at most five), then «Find a game»', () => {
    const games = Array.from({ length: 7 }, (_, i) => g(i + 1, `Гра ${i + 1}`));
    const r = gamesReply(games, withChannel, t);
    expect(r.text.split('\n')[0]).toBe('Найближчі відкриті ігри з вільними місцями:');
    expect(r.text).toContain('5. Гра 5\nD&D 5e · Онлайн');
    expect(r.text).not.toContain('Гра 6');
    const b = buttons(r);
    expect(b).toHaveLength(6);
    expect(b[0]).toEqual({
      text: '1. Гра 1',
      url: 'https://x.example/games/1?utm_source=tg_inline',
    });
    expect(b[5]!.url).toBe(withChannel.games);
  });

  it('a long title is cut in the button; no games — the plain reply', () => {
    const r = gamesReply([g(1, 'Д'.repeat(60))], withChannel, t);
    expect(buttons(r)[0]!.text).toBe(`1. ${'Д'.repeat(39)}…`);
    expect(gamesReply([], withChannel, t)).toEqual(commandReply('games', withChannel, t));
  });
});
