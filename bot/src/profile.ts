import type { Translate } from './i18n/t.js';
import { logger } from './lib/logger.js';

/** Мітка джерела в посиланнях бота: аналітика сайту бачить переходи з Telegram. */
export const SOURCE_BOT = 'bot';

/** Посилання, які бот дає людям (з міткою джерела). Каналу немає — команди й кнопки без нього. */
export type BotLinks = {
  site: string;
  games: string;
  newcomers: string;
  time: string;
  account: string;
  notifications: string;
  channel: string | null;
};

/** Адреса сайту з міткою `from` (наявні параметри зберігаються). */
export function withSource(url: string, source: string): string {
  const u = new URL(url);
  u.searchParams.set('utm_source', source);
  return u.toString();
}

export function botLinks(baseUrl: string, channelUrl: string | undefined): BotLinks {
  const base = baseUrl.replace(/\/+$/, '');
  const at = (path: string) => withSource(`${base}${path}`, SOURCE_BOT);
  return {
    site: at('/'),
    games: at('/games'),
    newcomers: at('/newcomers'),
    time: at('/time'),
    account: at('/account'),
    notifications: at('/settings/notifications'),
    channel: channelUrl ?? null,
  };
}

/** Команди меню (порядок — як у меню Telegram). `channel` — лише коли канал задано. */
export const MENU_COMMANDS = ['games', 'newcomers', 'time', 'channel', 'help'] as const;
export type MenuCommand = (typeof MENU_COMMANDS)[number];

export function menuCommands(links: BotLinks): MenuCommand[] {
  return MENU_COMMANDS.filter((c) => c !== 'channel' || links.channel !== null);
}

type UrlButton = { text: string; url: string };
export type Reply = {
  text: string;
  other: {
    reply_markup?: { inline_keyboard: UrlButton[][] };
    link_preview_options: { is_disabled: boolean };
  };
};

const reply = (text: string, buttons: (UrlButton | null)[]): Reply => {
  const rows = buttons.filter((b): b is UrlButton => b !== null).map((b) => [b]);
  return {
    text,
    other: {
      ...(rows.length > 0 ? { reply_markup: { inline_keyboard: rows } } : {}),
      link_preview_options: { is_disabled: true },
    },
  };
};

const channelButton = (links: BotLinks, t: Translate): UrlButton | null =>
  links.channel ? { text: t('buttons.channel'), url: links.channel } : null;

/** Привітання того, чий Telegram не прив'язано (чи невідомо): що це, і кнопки сайту, прив'язки й каналу. */
export function welcomeReply(links: BotLinks, t: Translate): Reply {
  return reply(t('start.welcome'), [
    { text: t('buttons.site'), url: links.site },
    { text: t('buttons.link'), url: links.account },
    channelButton(links, t),
  ]);
}

/** Привітання того, чий Telegram уже прив'язано: без інструкції прив'язки, з налаштуванням сповіщень. */
export function linkedWelcomeReply(links: BotLinks, t: Translate, nickname: string | null): Reply {
  const text = nickname ? t('start.welcomeLinked', { nickname }) : t('start.welcomeLinkedNoName');
  return reply(text, [
    { text: t('buttons.site'), url: links.site },
    { text: t('buttons.notifications'), url: links.notifications },
    channelButton(links, t),
  ]);
}

/** Відповідь на команду меню: одне речення й кнопка-посилання. */
export function commandReply(command: MenuCommand, links: BotLinks, t: Translate): Reply {
  switch (command) {
    case 'games':
      return reply(t('commands.games.reply'), [{ text: t('buttons.games'), url: links.games }]);
    case 'newcomers':
      return reply(t('commands.newcomers.reply'), [
        { text: t('buttons.newcomers'), url: links.newcomers },
      ]);
    case 'time':
      return reply(t('commands.time.reply'), [{ text: t('buttons.time'), url: links.time }]);
    case 'channel':
      return links.channel
        ? reply(t('commands.channel.reply'), [channelButton(links, t)])
        : reply(t('commands.channel.none'), [{ text: t('buttons.games'), url: links.games }]);
    case 'help':
      return reply(t(links.channel ? 'commands.help.reply' : 'commands.help.replyNoChannel'), [
        { text: t('buttons.site'), url: links.site },
        { text: t('buttons.link'), url: links.account },
      ]);
  }
}

/** Те з Bot API, що потрібно для профілю (спрощує тести). */
export type ProfileApi = {
  setMyDescription(description: string): Promise<unknown>;
  setMyShortDescription(shortDescription: string): Promise<unknown>;
  setMyCommands(commands: { command: string; description: string }[]): Promise<unknown>;
};

/**
 * Опис (видно в порожньому чаті до «Start»), короткий опис (профіль і поширення бота) і меню
 * команд. Виставляється при кожному старті — тексти живуть у коді, BotFather не потрібен. Збій не
 * зупиняє бота: профіль — прикраса, доставка сповіщень важливіша.
 */
export async function setupProfile(api: ProfileApi, links: BotLinks, t: Translate): Promise<void> {
  // Домен без схеми й мітки: у тексті опису він читається як адреса, а Telegram робить його посиланням.
  const site = new URL(links.site).host;
  const steps: [string, () => Promise<unknown>][] = [
    ['description', () => api.setMyDescription(t('profile.description', { site }))],
    ['shortDescription', () => api.setMyShortDescription(t('profile.short', { site }))],
    [
      'commands',
      () =>
        api.setMyCommands(
          menuCommands(links).map((command) => ({
            command,
            description: t(`commands.${command}.menu`),
          })),
        ),
    ],
  ];
  for (const [step, run] of steps) {
    try {
      await run();
    } catch (err) {
      logger.warn(
        { step, errName: err instanceof Error ? err.name : 'unknown' },
        'Не вдалося оновити профіль бота',
      );
    }
  }
}
