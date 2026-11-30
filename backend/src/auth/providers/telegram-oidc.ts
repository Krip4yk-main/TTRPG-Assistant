import * as oidc from 'openid-client';
import type { OAuthProvider } from './oauth.js';

const TELEGRAM_ISSUER = new URL('https://oauth.telegram.org');
const PROVIDER_TIMEOUT_SEC = 10;
const TELEGRAM_ID = /^[1-9]\d{0,19}$/;

/**
 * Числовий Telegram id із claim `id` (scope `profile`). Саме він, а не `sub`: `sub` — окреме число,
 * а за id живуть наявні акаунти, надгробки банів, `OWNER_TELEGRAM_ID` і чат бота.
 */
function telegramIdOf(claim: unknown): string {
  const id =
    typeof claim === 'number' && Number.isSafeInteger(claim)
      ? String(claim)
      : typeof claim === 'string'
        ? claim
        : '';
  if (!TELEGRAM_ID.test(id)) throw new Error('id_token without Telegram id');
  return id;
}

/**
 * Basic, як у документації Telegram: `base64(client_id:client_secret)` без відсоткового кодування
 * частин. `ClientSecretBasic` бібліотеки кодує їх (RFC 6749), і секрет із «-» чи «_» не збігся б.
 */
const plainBasic =
  (clientSecret: string): oidc.ClientAuth =>
  (_as, client, body, headers) => {
    const credentials = Buffer.from(`${client.client_id}:${clientSecret}`).toString('base64');
    headers.set('authorization', `Basic ${credentials}`);
    body.set('client_id', client.client_id);
  };

const text = (claim: unknown): string | undefined =>
  typeof claim === 'string' && claim !== '' ? claim : undefined;

/** Вхід через Telegram по OpenID Connect (https://core.telegram.org/bots/telegram-login). */
export function createTelegramProvider(opts: {
  clientId: string;
  clientSecret: string;
  publicBaseUrl: string;
  /** Лише для тестів: підміна мережевого шару `openid-client`. */
  customFetch?: oidc.CustomFetch;
}): OAuthProvider {
  const redirectUri = `${opts.publicBaseUrl.replace(/\/+$/, '')}/api/auth/telegram/callback`;

  // Як у Google: кешуємо лише успішний discovery.
  let config: Promise<oidc.Configuration> | null = null;
  const getConfig = (): Promise<oidc.Configuration> => {
    config ??= oidc
      .discovery(
        TELEGRAM_ISSUER,
        opts.clientId,
        // Типовий алгоритм у BotFather; інший там обирати не треба (вхід його не прийме).
        { id_token_signed_response_alg: 'RS256' },
        plainBasic(opts.clientSecret),
        {
          execute: [oidc.enableNonRepudiationChecks],
          timeout: PROVIDER_TIMEOUT_SEC,
          ...(opts.customFetch ? { [oidc.customFetch]: opts.customFetch } : {}),
        },
      )
      .catch((err: unknown) => {
        config = null;
        throw err;
      });
    return config;
  };

  return {
    id: 'telegram',
    // Без `nonce`: для цього потоку Telegram його не описує; код прив'язують state (кука) і PKCE.
    createAuthorizationUrl: async ({ state, codeVerifier }) => {
      const cfg = await getConfig();
      return oidc.buildAuthorizationUrl(cfg, {
        redirect_uri: redirectUri,
        // `telegram:bot_access` — дозвіл боту писати (сповіщення), як `request-access` віджета.
        scope: 'openid profile telegram:bot_access',
        state,
        code_challenge: await oidc.calculatePKCECodeChallenge(codeVerifier),
        code_challenge_method: 'S256',
      });
    },
    exchange: async ({ callbackParams, codeVerifier, state }) => {
      const cfg = await getConfig();
      const currentUrl = new URL(redirectUri);
      currentUrl.search = callbackParams.toString();
      // Бібліотека перевіряє state, PKCE, підпис ID Token (JWKS), iss, aud, exp/iat.
      const tokens = await oidc.authorizationCodeGrant(cfg, currentUrl, {
        pkceCodeVerifier: codeVerifier,
        expectedState: state,
        idTokenExpected: true,
      });
      const claims = tokens.claims();
      if (!claims) throw new Error('no id_token');
      return {
        provider: 'telegram',
        subject: telegramIdOf(claims.id),
        displayName: text(claims.name) ?? text(claims.preferred_username),
        avatarUrl: text(claims.picture) ?? null,
      };
    },
  };
}
