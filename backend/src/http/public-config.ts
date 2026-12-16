import { Router } from 'express';
import type { RequestHandler } from 'express';
import type { PublicConfigDto } from '@nri/shared';
import type { Env } from '../config/env.js';
import { channelUrl } from '../telegram-channel/channel-url.js';

type ConfigEnv = Pick<
  Env,
  | 'TELEGRAM_BOT_USERNAME'
  | 'TELEGRAM_BOT_TOKEN'
  | 'TELEGRAM_CLIENT_ID'
  | 'TELEGRAM_CLIENT_SECRET'
  | 'TELEGRAM_GAMES_CHANNEL_ID'
  | 'TELEGRAM_GAMES_CHANNEL_URL'
  | 'GOOGLE_CLIENT_ID'
  | 'GOOGLE_CLIENT_SECRET'
  | 'DISCORD_CLIENT_ID'
  | 'DISCORD_CLIENT_SECRET'
  | 'PUBLIC_CONTACT_EMAIL'
  | 'LEGAL_OWNER_NAME'
  | 'LEGAL_OWNER_ADDRESS'
  | 'LEGAL_OWNER_PHONE'
>;

/** Реквізити, яких бракує (закон вимагає їх на сайті): у журнал при старті прод-сервера. */
export function missingLegalEnv(env: ConfigEnv): string[] {
  const keys = [
    'LEGAL_OWNER_NAME',
    'LEGAL_OWNER_ADDRESS',
    'LEGAL_OWNER_PHONE',
    'PUBLIC_CONTACT_EMAIL',
  ] as const;
  return keys.filter((k) => !env[k]);
}

/**
 * Публічні налаштування для фронтенду, виведені з `.env` бекенду. Лише те, що й так видно на
 * сторінці входу: ім'я бота, які способи входу ввімкнено, публічний канал ігор і публічний email. Жодних секретів, прапорців dev-входу,
 * версій чи адрес.
 */
export function buildPublicConfig(env: ConfigEnv): PublicConfigDto {
  const username = env.TELEGRAM_BOT_USERNAME?.replace(/^@/, '') ?? '';
  const telegram = username !== '' && !!env.TELEGRAM_BOT_TOKEN;
  return {
    telegramBotUsername: telegram ? username : null,
    providers: {
      telegram,
      google: !!env.GOOGLE_CLIENT_ID && !!env.GOOGLE_CLIENT_SECRET,
      discord: !!env.DISCORD_CLIENT_ID && !!env.DISCORD_CLIENT_SECRET,
    },
    telegramOidc: !!env.TELEGRAM_CLIENT_ID && !!env.TELEGRAM_CLIENT_SECRET,
    gamesChannelEnabled: !!env.TELEGRAM_GAMES_CHANNEL_ID,
    unlistedGames: true,
    gamesChannelUrl: channelUrl(env),
    contactEmail: env.PUBLIC_CONTACT_EMAIL ?? null,
    owner: {
      name: env.LEGAL_OWNER_NAME ?? null,
      address: env.LEGAL_OWNER_ADDRESS ?? null,
      phone: env.LEGAL_OWNER_PHONE ?? null,
    },
  };
}

/**
 * `GET /api/public-config` (+ `partners` — чи є партнери на сайті, План 82) — без сесії й без CSRF-cookie (відповідь кешована публічно, тож
 * `Set-Cookie` у ній неприпустимий); кеш на хвилину. Змонтований до CSRF і сесії, під загальним
 * лімітом запитів.
 */
/** Прапорці з БД (План 82–83): що з партнерського сайт показує. */
export interface PartnerFlags {
  partners: boolean;
  shopKit: boolean;
  clubs: boolean;
  events: boolean;
  venues: boolean;
  poster: boolean;
  widgets: boolean;
  sponsorBlock: boolean;
  conventions: boolean;
  gameExchange: boolean;
}

export function publicConfigRouter(
  env: ConfigEnv,
  limiter: RequestHandler,
  partnerFlags?: () => Promise<PartnerFlags>,
): Router {
  const router = Router();
  router.get('/api/public-config', limiter, async (_req, res) => {
    // Партнери — з кешу Redis; збій не ламає конфіг: партнерських блоків просто не буде.
    let flags: PartnerFlags = {
      partners: false,
      shopKit: false,
      clubs: false,
      events: false,
      venues: false,
      poster: false,
      widgets: false,
      sponsorBlock: false,
      conventions: false,
      gameExchange: false,
    };
    try {
      if (partnerFlags) flags = await partnerFlags();
    } catch {
      // лишаємо вимкненим
    }
    res.set('Cache-Control', 'public, max-age=60');
    res.json({ ...buildPublicConfig(env), ...flags });
  });
  return router;
}
