// Збирає Kubernetes Secret `ttrpg-external` для dev-кластера (docs/ops/cluster.md, «Налаштування»).
// Викликає лише .github/workflows/secrets.yml: значення — зі змінних середовища, які крок перелічує
// поіменно; Secret (JSON) — у файл із першого аргументу, у журнал — тільки назви. Значень не
// друкувати ніколи: журнал публічного репозиторію видно всім.
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** Що власник задає в середовищі GitHub. Той самий перелік — у secrets.yml (перевіряє тест). */
export const ALLOWED = [
  'TELEGRAM_BOT_TOKEN',
  'TELEGRAM_BOT_USERNAME',
  'TELEGRAM_CLIENT_ID',
  'TELEGRAM_CLIENT_SECRET',
  'TELEGRAM_LOGIN_MAX_AGE_SEC',
  'OWNER_TELEGRAM_ID',
  'TELEGRAM_GAMES_CHANNEL_ID',
  'TELEGRAM_GAMES_CHANNEL_URL',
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
  'CALENDAR_IMPORT_KEY_PREVIOUS',
  'HEALTH_TOKEN',
  'HEALTH_FRONTEND_URL',
  'CLOUDFLARE_PROXIED',
  'AXIOM_DATASET',
  'AXIOM_URL',
  'LOG_ARCHIVE_BUCKET',
  'LOG_ARCHIVE_ENDPOINT',
  'LOG_ARCHIVE_ACCESS_KEY_ID',
  'LOG_ARCHIVE_SECRET_ACCESS_KEY',
  'LOG_ARCHIVE_REGION',
  'LOG_ARCHIVE_PREFIX',
  'BACKUP_S3_ENDPOINT',
  'BACKUP_S3_BUCKET',
  'BACKUP_S3_ACCESS_KEY_ID',
  'BACKUP_S3_SECRET_ACCESS_KEY',
  'BACKUP_S3_REGION',
];

/** Ставить кластер: його значення перемагає, тож звідси не надсилаємо. */
export const CLUSTER_SET = [
  'NODE_ENV',
  'DEPLOY_ENV',
  'PORT',
  'DATABASE_URL',
  'REDIS_URL',
  'TRUST_PROXY',
  'PUBLIC_BASE_URL',
  'DEV_LOGIN_ENABLED',
  'DEV_LOGIN_CODES',
  'IDENTITY_PEPPER',
  'INTERNAL_API_KEY',
  'CALENDAR_IMPORT_KEY',
];

/** Лише для машини розробника. */
export const LOCAL_ONLY = ['DATABASE_URL_TEST', 'DEV_OWNER_KEY'];

/**
 * @param {Record<string, string | undefined>} env
 * @returns {Record<string, string>} лише відомі непорожні налаштування.
 */
export function pickValues(env) {
  const values = {};
  for (const name of [...ALLOWED].sort()) {
    // Зайвий перенос рядка в кінці вставленого значення ламає токени.
    const value = (env[name] ?? '').replace(/[\r\n]+$/, '');
    if (value !== '') values[name] = value;
  }
  return values;
}

function main() {
  const { SECRET_NAME, SECRET_NAMESPACE } = process.env;
  const out = process.argv[2];
  if (!SECRET_NAME || !SECRET_NAMESPACE || !out) throw new Error('missing name, namespace or file');
  const values = pickValues(process.env);
  const names = Object.keys(values);
  if (names.length === 0) {
    throw new Error('no known secret or variable found: check the environment');
  }
  console.log(`sealing ${names.length} values:`);
  for (const name of names) console.log(`  ${name}`);
  const secret = {
    apiVersion: 'v1',
    kind: 'Secret',
    type: 'Opaque',
    metadata: { name: SECRET_NAME, namespace: SECRET_NAMESPACE },
    stringData: values,
  };
  writeFileSync(out, JSON.stringify(secret), { mode: 0o600 });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (err) {
    console.error(err.message);
    process.exitCode = 1;
  }
}
