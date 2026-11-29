import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { Api, Bot } from 'grammy';
import { createBackendClient } from './api/backend-client.js';
import type { BackendClient } from './api/backend-client.js';
import { loadEnv } from './config/env.js';
import { CHANNEL_API_TIMEOUT_SEC, startChannelLoop } from './delivery/channel.js';
import { handleCallback } from './delivery/callbacks.js';
import { startPoller } from './delivery/poller.js';
import { renderItem } from './delivery/render.js';
import { startHeartbeat } from './heartbeat.js';
import { makeT, type Translate } from './i18n/t.js';
import { voiceT } from './i18n/voices.js';
import { configureLogger, logger } from './lib/logger.js';

export { makeT, type Translate };

/** Мінімум від grammY-контексту, потрібний обробнику (спрощує тести). */
export type StartCtx = {
  match: string;
  from?: { id: number; username?: string; first_name: string };
  reply(text: string): Promise<unknown>;
};

/**
 * `/start` без токена — привітання; `/start <token>` — прив'язка Telegram до акаунта (успіх —
 * голосом дизайну акаунта).
 */
export async function handleStart(
  ctx: StartCtx,
  client: Pick<BackendClient, 'linkTelegram'>,
  t: Translate,
): Promise<void> {
  const token = ctx.match.trim();
  if (!token || !ctx.from) {
    await ctx.reply(t('start.welcome'));
    return;
  }
  const result = await client.linkTelegram(
    token,
    ctx.from.id,
    ctx.from.username ?? ctx.from.first_name,
  );
  if (result.ok) {
    await ctx.reply(voiceT(result.theme)('link.success', { nickname: result.nickname }));
  } else {
    await ctx.reply(t(`link.${result.reason}`));
  }
}

export async function main(): Promise<void> {
  if (existsSync('.env')) process.loadEnvFile('.env');
  const env = loadEnv();
  configureLogger({
    level: env.LOG_LEVEL,
    nodeEnv: env.NODE_ENV,
    secrets: [env.TELEGRAM_BOT_TOKEN, env.INTERNAL_API_KEY],
  });
  const client = createBackendClient(env.BACKEND_INTERNAL_URL, env.INTERNAL_API_KEY);
  const t = makeT();
  const bot = new Bot(env.TELEGRAM_BOT_TOKEN);
  bot.command('start', (ctx) => handleStart(ctx, client, t));
  // Кнопки сповіщень (затвердити/відхилити заявку, RSVP); права перевіряє бекенд.
  bot.on('callback_query:data', (ctx) => handleCallback(ctx, client, t));
  bot.catch((err) => {
    // Лише тип помилки: у повідомленнях/URL може бути токен.
    logger.error(
      { errName: err.error instanceof Error ? err.error.name : 'unknown' },
      'Помилка обробки оновлення',
    );
  });
  // Доставка сповіщень: опитування черги бекенда кожні 3 с.
  const poller = startPoller({
    client,
    api: bot.api,
    render: (item) => renderItem(item, env.PUBLIC_BASE_URL),
  });
  // Дописи Telegram-каналу (План 34): окремий цикл і окремий клієнт із коротким таймаутом.
  const channel = startChannelLoop({
    client,
    api: new Api(env.TELEGRAM_BOT_TOKEN, { timeoutSeconds: CHANNEL_API_TIMEOUT_SEC }),
  });
  let heartbeat: { stop(): void } | undefined;
  const stop = (): void => {
    heartbeat?.stop();
    void Promise.allSettled([poller.stop(), channel.stop()]).finally(() => void bot.stop());
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  await bot.start({
    onStart: (me) => {
      logger.info({ bot: me.username }, `Бот @${me.username} запущено (long polling)`);
      // Сигнал життя для стану сервісів (План 25) — лише поки працює long polling.
      heartbeat = startHeartbeat({ client, isRunning: () => bot.isRunning() });
    },
  });
}

// Запуск лише коли файл виконується напряму (не під час імпорту в тестах).
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err: unknown) => {
    logger.fatal(err instanceof Error ? err.message : 'Не вдалося запустити бота');
    process.exit(1);
  });
}
