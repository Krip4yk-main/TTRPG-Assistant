// Збирає env-файли стека продакшену на Swarm (План 72, docs/ops/swarm.md): кореневий .env (значення для
// ${…} у deploy/docker/stack.swarm.yml), backend/.env, bot/.env і cloudflared/.env — у теку з першого
// аргументу. Викликає лише .github/workflows/deploy.yml (job prod-files): значення — зі змінних середовища,
// які крок перелічує поіменно; далі ці файли шифрує SOPS під публічний age-ключ сервера. У журнал — тільки
// назви, ніколи значення: журнал публічного репозиторію видно всім.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

/** Кореневий .env: те, що стек підставляє в mysql і backup. */
export const ROOT = [
  'MYSQL_ROOT_PASSWORD',
  'MYSQL_USER',
  'MYSQL_PASSWORD',
  // користувач MySQL `backup`: його створює mysql-init/backup-user.sh при першому запуску (План 76)
  'BACKUP_DB_PASSWORD',
  'BACKUP_PASSPHRASE',
  'R2_ACCOUNT_ID',
  'R2_BACKUP_BUCKET',
  'R2_BACKUP_ACCESS_KEY_ID',
  'R2_BACKUP_SECRET_ACCESS_KEY',
];

/** backend/.env (і міграції). */
export const BACKEND = [
  'PUBLIC_BASE_URL',
  'IDENTITY_PEPPER',
  'INTERNAL_API_KEY',
  'CALENDAR_IMPORT_KEY',
  'CALENDAR_IMPORT_KEY_PREVIOUS',
  'TELEGRAM_BOT_TOKEN',
  'TELEGRAM_BOT_USERNAME',
  'TELEGRAM_CLIENT_ID',
  'TELEGRAM_CLIENT_SECRET',
  'TELEGRAM_LOGIN_MAX_AGE_SEC',
  'OWNER_TELEGRAM_ID',
  'TELEGRAM_GAMES_CHANNEL_ID',
  'TELEGRAM_GAMES_CHANNEL_URL',
  'TELEGRAM_CHANNEL_DIGEST',
  'PUBLIC_CONTACT_EMAIL',
  'LEGAL_OWNER_NAME',
  'LEGAL_OWNER_ADDRESS',
  'LEGAL_OWNER_PHONE',
  'GOOGLE_CLIENT_ID',
  'GOOGLE_CLIENT_SECRET',
  'DISCORD_CLIENT_ID',
  'DISCORD_CLIENT_SECRET',
  'LOG_LEVEL',
  'SESSION_TTL_DAYS',
  'RATE_LIMIT_WINDOW_SEC',
  'RATE_LIMIT_MAX',
  'RATE_LIMIT_AUTH_MAX',
  'REALTIME_ADAPTER_KEY',
  'HEALTH_TOKEN',
  'CLOUDFLARE_PROXIED',
  'R2_ACCOUNT_ID',
  'R2_BACKUP_BUCKET',
  'R2_READ_ACCESS_KEY_ID',
  'R2_READ_SECRET_ACCESS_KEY',
];

/** bot/.env. */
export const BOT = [
  'TELEGRAM_BOT_TOKEN',
  'INTERNAL_API_KEY',
  'PUBLIC_BASE_URL',
  'LOG_LEVEL',
  'TELEGRAM_GAMES_CHANNEL_URL',
];

/** cloudflared/.env: токен тунелю сайту. */
export const CLOUDFLARED = ['TUNNEL_TOKEN'];

/** Задає сам стек (environment у stack.swarm.yml), тож у файли не йде. */
export const STACK_SET = [
  'NODE_ENV',
  'DEPLOY_ENV',
  'PORT',
  'DATABASE_URL',
  'REDIS_URL',
  'TRUST_PROXY',
  'DEV_LOGIN_ENABLED',
  'HEALTH_FRONTEND_URL',
  'BACKEND_INTERNAL_URL',
];

/** Не для продакшену: вхід розробника й локальні налаштування. */
export const NOT_IN_PROD = [
  'DEV_LOGIN_CODES',
  'DEV_OWNER_KEY',
  'DATABASE_URL_TEST',
  // Лише локально: тунель Tailscale і адреса прослуховування (у контейнері — усі адреси).
  'LOCAL_TUNNEL_ORIGIN',
  'LOCAL_TUNNEL_USERS',
  'LISTEN_HOST',
  // Архів логів у R2 замінив Loki Кейна (180 днів, План 76).
  'R2_LOGS_BUCKET',
  'R2_LOGS_PREFIX',
];

/** Без цих значень стек не стартує: краще зупинити збірку, ніж зламати деплой. */
export const REQUIRED = [
  'MYSQL_ROOT_PASSWORD',
  'MYSQL_USER',
  'MYSQL_PASSWORD',
  'BACKUP_DB_PASSWORD',
  'PUBLIC_BASE_URL',
  'IDENTITY_PEPPER',
  'INTERNAL_API_KEY',
  'TELEGRAM_BOT_TOKEN',
  'TUNNEL_TOKEN',
];

/** Усі назви, які крок робочого процесу має передати (перевіряє тест). */
export const ALL = [...new Set([...ROOT, ...BACKEND, ...BOT, ...CLOUDFLARED])].sort();

/**
 * @param {Record<string, string | undefined>} env
 * @returns {{ files: Record<string, string>, missing: string[], invalid: string[] }}
 *   files: шлях відносно теки → вміст dotenv; missing — обов'язкові порожні; invalid — з переносом рядка.
 */
export function buildFiles(env) {
  const value = (name) => (env[name] ?? '').replace(/[\r\n]+$/, '');
  const invalid = ALL.filter((name) => /[\r\n]/.test(value(name)));
  const missing = REQUIRED.filter((name) => value(name) === '');
  const render = (names) =>
    names
      .filter((name) => value(name) !== '')
      .map((name) => `${name}=${value(name)}\n`)
      .join('');
  const files = {
    '.env': render(ROOT),
    'backend/.env': render(BACKEND),
    'bot/.env': render(BOT),
    'cloudflared/.env': render(CLOUDFLARED),
  };
  return { files, missing, invalid };
}

function main() {
  const out = process.argv[2];
  if (!out) throw new Error('usage: node scripts/swarm-env.mjs <folder>');
  const { files, missing, invalid } = buildFiles(process.env);
  if (invalid.length > 0) {
    throw new Error(`a value spans several lines (dotenv cannot hold it): ${invalid.join(', ')}`);
  }
  if (missing.length > 0) {
    throw new Error(`required values are not set in the environment: ${missing.join(', ')}`);
  }
  for (const [file, content] of Object.entries(files)) {
    const path = join(out, file);
    mkdirSync(join(path, '..'), { recursive: true, mode: 0o700 });
    writeFileSync(path, content, { mode: 0o600 });
    const names = content
      .split('\n')
      .filter(Boolean)
      .map((line) => line.slice(0, line.indexOf('=')));
    console.log(`${file}: ${names.join(', ')}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (err) {
    console.error(err.message);
    process.exitCode = 1;
  }
}
