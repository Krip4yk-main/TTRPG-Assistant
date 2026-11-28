import { createRequire } from 'node:module';
import pino, { type DestinationStream, type Level, type LevelWithSilent, type Logger } from 'pino';
import {
  REDACTED,
  compileSecretMatcher,
  redactLogKeys,
  scrubLogText,
  serializeErrorForLog,
} from '@nri/shared';

/**
 * Єдиний логер бекенду (План 23): pino, JSON у stdout, рівень з `LOG_LEVEL`
 * (за замовчуванням `info` у production, `debug` локально, `silent` у тестах), `pino-pretty`
 * лише локально (devDependency: у production-образі його немає — тоді звичайний JSON).
 * Спільні поля: `service`, `env` (DEPLOY_ENV), `version`; HTTP-лог додає `reqId`.
 *
 * Секрети не потрапляють у лог ніколи: чутливі ключі (cookie, authorization, x-csrf-token,
 * паролі, токени, коди dev-входу, email…) — `[REDACTED]` на будь-якій глибині й у pino `redact`;
 * готовий рядок додатково чиститься від email, токена ICS у `/api/cal/…`, облікових даних в URL
 * і значень секретів із env (`configureLogger`).
 */

export const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const;
export type LogLevel = LevelWithSilent;
export type { Logger };

export function defaultLogLevel(nodeEnv: string | undefined): LogLevel {
  if (nodeEnv === 'test') return 'silent';
  return nodeEnv === 'production' ? 'info' : 'debug';
}

function isLogLevel(v: string | undefined): v is LogLevel {
  return (LOG_LEVELS as readonly string[]).includes(v ?? '');
}

/** Шляхи для pino `redact` (додатково до глибокого редагування ключів). */
export const REDACT_PATHS = [
  'req.headers.cookie',
  'req.headers.authorization',
  'req.headers["x-csrf-token"]',
  'req.headers["x-internal-key"]',
  'res.headers["set-cookie"]',
  'headers.cookie',
  'headers.authorization',
  'headers["x-csrf-token"]',
  'headers["x-internal-key"]',
  '*.password',
  '*.token',
];

const require = createRequire(import.meta.url);

function packageVersion(): string {
  try {
    return (require('../../package.json') as { version?: string }).version ?? 'unknown';
  } catch {
    return 'unknown';
  }
}

function prettyAvailable(): boolean {
  try {
    require.resolve('pino-pretty');
    return true;
  } catch {
    return false;
  }
}

/** Куди пишуться рядки й які значення маскуються; змінюється лише через функції нижче. */
const state: { secrets: RegExp | null; stream: { write(s: string): unknown } } = {
  secrets: null,
  stream: process.stdout,
};

type LoggerOptions = {
  service: string;
  env: string;
  version: string;
  level: LogLevel;
};

function pinoOptions(o: LoggerOptions, secrets: () => RegExp | null): pino.LoggerOptions {
  return {
    level: o.level,
    base: { service: o.service, env: o.env, version: o.version },
    timestamp: pino.stdTimeFunctions.isoTime,
    redact: { paths: REDACT_PATHS, censor: REDACTED },
    formatters: {
      level: (label) => ({ level: label }),
      log: (obj) => redactLogKeys(obj) as Record<string, unknown>,
    },
    serializers: {
      // Без даних запиту: params/SQL-значення Drizzle, тексти MySQL, повідомлення причин.
      err: (e: unknown) => serializeErrorForLog(e) as pino.SerializedError,
    },
    hooks: { streamWrite: (s) => scrubLogText(s, secrets()) },
  };
}

const nodeEnv = process.env.NODE_ENV;
const startLevel = isLogLevel(process.env.LOG_LEVEL)
  ? process.env.LOG_LEVEL
  : defaultLogLevel(nodeEnv);
const usePretty = (nodeEnv ?? 'development') === 'development' && prettyAvailable();
if (usePretty) {
  state.stream = pino.transport({
    target: 'pino-pretty',
    options: {
      colorize: true,
      translateTime: 'SYS:HH:MM:ss.l',
      ignore: 'pid,hostname,service,env,version',
    },
  }) as DestinationStream;
}

/** Логер застосунку. Рівень і секрети уточнює `configureLogger` після перевірки env. */
export const logger: Logger = pino(
  pinoOptions(
    {
      service: 'backend',
      env: process.env.DEPLOY_ENV ?? 'local',
      version: process.env.APP_VERSION ?? packageVersion(),
      level: startLevel,
    },
    () => state.secrets,
  ),
  { write: (s: string) => void state.stream.write(s) },
);

/** Після `loadEnv`: рівень з `LOG_LEVEL` (або типовий для NODE_ENV) і значення секретів для маскування. */
export function configureLogger(cfg: {
  level?: LogLevel | undefined;
  nodeEnv: string;
  secrets: readonly (string | undefined)[];
}): void {
  logger.level = cfg.level ?? defaultLogLevel(cfg.nodeEnv);
  // Один вираз на всі секрети — будується тут раз, а не на кожен рядок логу.
  state.secrets = compileSecretMatcher(
    cfg.secrets.filter((s): s is string => typeof s === 'string' && s.length > 0),
  );
}

/**
 * @internal test-only. Тести: перехоплює вихід логера застосунку (уже після редагування) у масив JSON-об'єктів.
 * `restore()` повертає попередні приймач, рівень і секрети.
 */
export function captureLogs(level: Level = 'trace'): {
  lines: Record<string, unknown>[];
  raw: string[];
  restore(): void;
} {
  const prev = { stream: state.stream, level: logger.level, secrets: state.secrets };
  const raw: string[] = [];
  const lines: Record<string, unknown>[] = [];
  state.stream = {
    write: (s: string) => {
      raw.push(s);
      lines.push(JSON.parse(s) as Record<string, unknown>);
    },
  };
  logger.level = level;
  return {
    lines,
    raw,
    restore: () => {
      state.stream = prev.stream;
      logger.level = prev.level;
      state.secrets = prev.secrets;
    },
  };
}
