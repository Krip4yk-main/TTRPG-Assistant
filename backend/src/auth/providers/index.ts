import type { Env } from '../../config/env.js';
import { createDiscordProvider } from './discord.js';
import { createGoogleProvider } from './google.js';
import type { OAuthProvider } from './oauth.js';
import { createTelegramProvider } from './telegram-oidc.js';

/** Провайдери за замовчуванням з env: кожен — лише коли задано обидва його ключі. */
export function defaultOAuthProviders(env: Env): Record<string, OAuthProvider> {
  const out: Record<string, OAuthProvider> = {};
  if (env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET) {
    out.google = createGoogleProvider({
      clientId: env.GOOGLE_CLIENT_ID,
      clientSecret: env.GOOGLE_CLIENT_SECRET,
      publicBaseUrl: env.PUBLIC_BASE_URL,
    });
  }
  if (env.DISCORD_CLIENT_ID && env.DISCORD_CLIENT_SECRET) {
    out.discord = createDiscordProvider({
      clientId: env.DISCORD_CLIENT_ID,
      clientSecret: env.DISCORD_CLIENT_SECRET,
      publicBaseUrl: env.PUBLIC_BASE_URL,
    });
  }
  if (env.TELEGRAM_CLIENT_ID && env.TELEGRAM_CLIENT_SECRET) {
    out.telegram = createTelegramProvider({
      clientId: env.TELEGRAM_CLIENT_ID,
      clientSecret: env.TELEGRAM_CLIENT_SECRET,
      publicBaseUrl: env.PUBLIC_BASE_URL,
    });
  }
  return out;
}
