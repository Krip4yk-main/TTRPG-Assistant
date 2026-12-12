import { z } from 'zod';

const bool = z
  .enum(['true', 'false'])
  .default('false')
  .transform((v) => v === 'true');

const optional = z.string().min(1).optional();

/**
 * Ключ шифрування посилань імпорту iCal (AES-256-GCM): base64 рівно 32 байтів
 * (`openssl rand -base64 32`). Не задано — імпорт вимкнено (API відповідає
 * `CALENDAR_IMPORT_DISABLED`), посилання у відкритому вигляді не зберігаються ніколи.
 */
const calendarImportKey = z
  .string()
  .refine((v) => /^[A-Za-z0-9+/]+={0,2}$/.test(v) && Buffer.from(v, 'base64').length === 32)
  .optional();

/** Повідомлення, які варто показати поруч із ключем (а не лише назву ключа). */
const HTTPS_IN_PROD = 'must be an https:// URL in production';
const PROD_IN_DEPLOY = 'must be production when DEPLOY_ENV is dev or prod';
const NOT_ON_PROD = 'must not be set when DEPLOY_ENV=prod';
const BOTH_TELEGRAM_KEYS = 'set both TELEGRAM_CLIENT_ID and TELEGRAM_CLIENT_SECRET or neither';
const CODES_REQUIRED_ON_DEV = 'required when DEV_LOGIN_ENABLED=true on DEPLOY_ENV=dev';
const CODE_TOO_SHORT = 'each code must be at least 24 characters (at most 256)';
const CODE_LOW_ENTROPY = 'each code must have at least 8 distinct characters (use random codes)';
const CODES_MALFORMED = 'comma-separated codes or label:code, labels [A-Za-z0-9_.-], no duplicates';
/** Показуються поруч із ключем; значень у тексті помилки немає ніколи (там можуть бути секрети). */
const EXPLAINED = new Set([
  HTTPS_IN_PROD,
  PROD_IN_DEPLOY,
  NOT_ON_PROD,
  BOTH_TELEGRAM_KEYS,
  CODES_REQUIRED_ON_DEV,
  CODE_TOO_SHORT,
  CODE_LOW_ENTROPY,
  CODES_MALFORMED,
]);

export const DEV_LOGIN_CODE_MIN = 24;
/** Проти очевидно слабких кодів (`aaaa…`, `abcabc…`): мінімум різних символів. */
const DEV_LOGIN_CODE_MIN_DISTINCT = 8;
const DEV_LOGIN_CODE_MAX = 256;
const DEV_LOGIN_LABEL = /^[A-Za-z0-9_.-]{1,32}$/;

/** Код dev-входу на бета-сервері: мітка (для журналу) і сам код (секрет). */
export interface DevLoginCode {
  label: string;
  code: string;
}

/**
 * `DEV_LOGIN_CODES`: коди через кому, кожен — `код` або `мітка:код` (до першої `:`). Без мітки
 * мітка — `#позиція` (з 1). Код ≥ 24 символів, з них ≥ 8 різних; порожні записи й дублікати — помилка старту.
 */
const devLoginCodes = z
  .string()
  .optional()
  .transform((raw, ctx): DevLoginCode[] => {
    if (raw === undefined) return [];
    const out: DevLoginCode[] = [];
    const fail = (message: string) => {
      ctx.addIssue({ code: 'custom', message });
      return z.NEVER;
    };
    for (const [i, entry] of raw.split(',').entries()) {
      const item = entry.trim();
      const colon = item.indexOf(':');
      const label = colon === -1 ? `#${i + 1}` : item.slice(0, colon).trim();
      const code = colon === -1 ? item : item.slice(colon + 1).trim();
      if (!item || (colon !== -1 && !DEV_LOGIN_LABEL.test(label)) || /\s/.test(code)) {
        return fail(CODES_MALFORMED);
      }
      if (code.length < DEV_LOGIN_CODE_MIN || code.length > DEV_LOGIN_CODE_MAX) {
        return fail(CODE_TOO_SHORT);
      }
      if (new Set(code).size < DEV_LOGIN_CODE_MIN_DISTINCT) return fail(CODE_LOW_ENTROPY);
      out.push({ label, code });
    }
    const unique = (xs: string[]) => new Set(xs).size === xs.length;
    if (!unique(out.map((c) => c.code)) || !unique(out.map((c) => c.label))) {
      return fail(CODES_MALFORMED);
    }
    return out;
  });

export const DEPLOY_ENVS = ['local', 'dev', 'prod'] as const;
export type DeployEnv = (typeof DEPLOY_ENVS)[number];

const schema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    /**
     * Середовище розгортання: `local` (машина розробника), `dev` (окремий тестовий сервер),
     * `prod`. `dev` і `prod` вимагають тих самих налаштувань, що й NODE_ENV=production.
     */
    DEPLOY_ENV: z.enum(DEPLOY_ENVS).default('local'),
    PORT: z.coerce.number().int().positive().default(3000),
    /** Адреса, на якій слухає API; не задано — усі (так треба в контейнері). Локально — `127.0.0.1`. */
    LISTEN_HOST: z.string().trim().min(1).optional(),
    /** Рівень логів (План 23); не задано — `info` у production, `debug` локально, `silent` у тестах. */
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).optional(),
    PUBLIC_BASE_URL: z.string().min(1).default('http://localhost:4200'),
    DATABASE_URL: z.string().min(1),
    DATABASE_URL_TEST: optional,
    REDIS_URL: z.string().min(1),
    /** Префікс каналів Redis-адаптера Socket.IO (усі екземпляри одного розгортання — однаковий). */
    REALTIME_ADAPTER_KEY: z.string().min(1).default('socket.io'),
    SESSION_TTL_DAYS: z.coerce.number().int().positive().default(30),
    IDENTITY_PEPPER: z.string().min(32),
    INTERNAL_API_KEY: z.string().min(32),
    TELEGRAM_BOT_TOKEN: optional,
    TELEGRAM_BOT_USERNAME: optional,
    /** Вхід через Telegram по OpenID (План 41): обидва ключі з BotFather; без них — віджет. */
    TELEGRAM_CLIENT_ID: z
      .string()
      .regex(/^\d{1,20}$/)
      .optional(),
    TELEGRAM_CLIENT_SECRET: optional,
    TELEGRAM_LOGIN_MAX_AGE_SEC: z.coerce.number().int().positive().default(86400),
    /**
     * Telegram user id власника платформи (План 20): перевірений вхід чи прив'язка Telegram з
     * цим id, коли власника ще немає, робить акаунт власником. Не задано — як раніше.
     */
    OWNER_TELEGRAM_ID: z
      .string()
      .regex(/^[1-9]\d{0,19}$/)
      .optional(),
    /** Публічний Telegram-канал нових ігор (План 34): `-100…` чи `@name`; не задано — вимкнено. */
    TELEGRAM_GAMES_CHANNEL_ID: z
      .string()
      .regex(/^(-100\d{5,16}|@[A-Za-z][A-Za-z0-9_]{3,31})$/)
      .optional(),
    /** Посилання на канал для сайту; не задано — з `@name`. */
    TELEGRAM_GAMES_CHANNEL_URL: z
      .string()
      .regex(/^https:\/\/t\.me\/[A-Za-z0-9_+/-]{1,64}$/)
      .optional(),
    /** Щопонеділкова добірка в Telegram-каналі: `off` — вимкнено (типово ввімкнено, якщо є канал). */
    TELEGRAM_CHANNEL_DIGEST: z.enum(['on', 'off']).default('on'),
    /** Публічний email для звернень (сторінки умов і політики); не задано — форма «Відгук». */
    PUBLIC_CONTACT_EMAIL: z.email().max(254).optional(),
    /** Реквізити власника для умов, політики й «Контактів»: повне ім'я, адреса, телефон. */
    LEGAL_OWNER_NAME: z.string().trim().min(1).max(160).optional(),
    LEGAL_OWNER_ADDRESS: z.string().trim().min(1).max(255).optional(),
    LEGAL_OWNER_PHONE: z
      .string()
      .trim()
      .regex(/^\+?[0-9 ()-]{7,24}$/)
      .optional(),
    GOOGLE_CLIENT_ID: optional,
    GOOGLE_CLIENT_SECRET: optional,
    DISCORD_CLIENT_ID: optional,
    DISCORD_CLIENT_SECRET: optional,
    /**
     * Dev-вхід (за нікнеймом, без OAuth). `local`: лише з localhost, власник — за `DEV_OWNER_KEY`.
     * `dev` (бета): лише з кодом із `DEV_LOGIN_CODES`, без персоналу, `DEV_OWNER_KEY` не діє.
     * `prod`: заборонено — будь-яке з трьох значень зупиняє старт.
     */
    DEV_LOGIN_ENABLED: bool,
    DEV_LOGIN_CODES: devLoginCodes,
    DEV_OWNER_KEY: optional,
    /**
     * Тунель Tailscale до локального сервера (лише `DEPLOY_ENV=local`): адреса тунелю (`https://<машина>.<tailnet>.ts.net`)
     * для сокетів і логіни Tailscale (через кому), яким дозволено dev-вхід через тунель — і лише з
     * `DEV_OWNER_KEY` (для будь-якого ніка). Не задано — тунель не діє.
     */
    LOCAL_TUNNEL_ORIGIN: z.url({ protocol: /^https$/ }).optional(),
    LOCAL_TUNNEL_USERS: z
      .string()
      .optional()
      .transform((s) =>
        (s ?? '')
          .split(',')
          .map((v) => v.trim().toLowerCase())
          .filter(Boolean),
      ),
    TRUST_PROXY: z.coerce.number().int().min(0).default(0),
    RATE_LIMIT_WINDOW_SEC: z.coerce.number().int().positive().default(300),
    RATE_LIMIT_MAX: z.coerce.number().int().positive().default(300),
    RATE_LIMIT_AUTH_MAX: z.coerce.number().int().positive().default(20),
    CALENDAR_IMPORT_KEY: calendarImportKey,
    /** Попередній ключ (ротація): лише для розшифрування; на наступній синхронізації — перешифрування. */
    CALENDAR_IMPORT_KEY_PREVIOUS: calendarImportKey,
    /**
     * Токен `GET /api/health/services` (План 25, `Authorization: Bearer …`). Не задано —
     * ендпоінт вимкнено (404). Випадковий рядок ≥ 32 символів (`openssl rand -hex 32`).
     */
    HEALTH_TOKEN: z.string().min(32).max(256).optional(),
    /** Адреса статики фронтенду для перевірки `frontend` (напр. внутрішня `http://frontend`); не задано — `not_configured`. */
    HEALTH_FRONTEND_URL: z.url({ protocol: /^https?$/ }).optional(),
    /** Домен за Cloudflare (проксі): вмикає перевірку `cloudflare`. */
    CLOUDFLARE_PROXIED: bool,
    /**
     * Cloudflare R2 (бекапи й архів логів): ID акаунта Cloudflare (32 шістнадцяткові символи), адреса —
     * `https://<ID>.r2.cloudflarestorage.com`. Бекенд лише читає перелік файлів у двох бакетах (час
     * останнього бекапу й останнього вивантаження логів) — окремим ключем R2 лише на читання.
     */
    R2_ACCOUNT_ID: z
      .string()
      .regex(/^[0-9a-f]{32}$/i, 'expected the 32-character Cloudflare account ID')
      .optional(),
    R2_BACKUP_BUCKET: optional,
    R2_LOGS_BUCKET: optional,
    R2_LOGS_PREFIX: z.string().min(1).default('logs'),
    R2_READ_ACCESS_KEY_ID: optional,
    R2_READ_SECRET_ACCESS_KEY: optional,
  })
  .refine((e) => !e.TELEGRAM_CLIENT_ID === !e.TELEGRAM_CLIENT_SECRET, {
    path: ['TELEGRAM_CLIENT_SECRET'],
    message: BOTH_TELEGRAM_KEYS,
  })
  // Розгортання dev/prod працює як production (secure-cookie, https-посилання).
  .refine((e) => e.DEPLOY_ENV === 'local' || e.NODE_ENV === 'production', {
    path: ['NODE_ENV'],
    message: PROD_IN_DEPLOY,
  })
  // Реліз: dev-входу немає взагалі — налаштування для нього означають помилку конфігурації.
  .superRefine((e, ctx) => {
    if (e.DEPLOY_ENV === 'prod') {
      const set = {
        DEV_LOGIN_ENABLED: e.DEV_LOGIN_ENABLED,
        DEV_LOGIN_CODES: e.DEV_LOGIN_CODES.length > 0,
        DEV_OWNER_KEY: e.DEV_OWNER_KEY !== undefined,
      };
      for (const [key, isSet] of Object.entries(set)) {
        if (isSet) ctx.addIssue({ code: 'custom', path: [key], message: NOT_ON_PROD });
      }
    }
    // Тунель до локального сервера — лише локально.
    if (e.DEPLOY_ENV !== 'local') {
      if (e.LOCAL_TUNNEL_ORIGIN) {
        ctx.addIssue({ code: 'custom', path: ['LOCAL_TUNNEL_ORIGIN'], message: 'local only' });
      }
      if (e.LOCAL_TUNNEL_USERS.length > 0) {
        ctx.addIssue({ code: 'custom', path: ['LOCAL_TUNNEL_USERS'], message: 'local only' });
      }
    }
    if (e.DEPLOY_ENV === 'dev' && e.DEV_LOGIN_ENABLED && e.DEV_LOGIN_CODES.length === 0) {
      ctx.addIssue({ code: 'custom', path: ['DEV_LOGIN_CODES'], message: CODES_REQUIRED_ON_DEV });
    }
  })
  // У production посилання в листах, Telegram та ICS ведуть на PUBLIC_BASE_URL — лише https.
  .refine(
    (e) =>
      (e.NODE_ENV !== 'production' && e.DEPLOY_ENV === 'local') ||
      /^https:\/\/[^/]/i.test(e.PUBLIC_BASE_URL),
    { path: ['PUBLIC_BASE_URL'], message: HTTPS_IN_PROD },
  );

export type Env = z.infer<typeof schema>;

export function loadEnv(source: Record<string, string | undefined> = process.env): Env {
  // Порожні значення з .env трактуємо як «не задано».
  const cleaned = Object.fromEntries(
    Object.entries(source).filter(([, v]) => v !== undefined && v !== ''),
  );
  const parsed = schema.safeParse(cleaned);
  if (!parsed.success) {
    const keys = [
      ...new Set(
        parsed.error.issues.map((i) => {
          const key = i.path.join('.');
          return EXPLAINED.has(i.message) ? `${key} (${i.message})` : key;
        }),
      ),
    ];
    throw new Error(`Invalid environment, check: ${keys.join(', ')}`);
  }
  return parsed.data;
}

/** Значення секретів з env, які логер маскує в будь-якому тексті (План 23). */
export function logSecrets(env: Env): string[] {
  return [
    env.INTERNAL_API_KEY,
    env.IDENTITY_PEPPER,
    env.TELEGRAM_BOT_TOKEN,
    env.TELEGRAM_CLIENT_SECRET,
    env.GOOGLE_CLIENT_SECRET,
    env.DISCORD_CLIENT_SECRET,
    env.DEV_OWNER_KEY,
    env.CALENDAR_IMPORT_KEY,
    env.CALENDAR_IMPORT_KEY_PREVIOUS,
    env.HEALTH_TOKEN,
    env.R2_READ_SECRET_ACCESS_KEY,
    ...env.DEV_LOGIN_CODES.map((c) => c.code),
  ].filter((v): v is string => typeof v === 'string' && v.length > 0);
}
