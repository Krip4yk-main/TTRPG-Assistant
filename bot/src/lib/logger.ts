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
 * Єдиний логер бота (План 23) — як у бекенді: pino, JSON у stdout, рівень з `LOG_LEVEL`
 * (за замовчуванням `info` у production, `debug` локально, `silent` у тестах), `pino-pretty` лише
 * локально (devDependency). Спільні поля: `service`, `env` (DEPLOY_ENV), `version`.
 * Чутливі ключі — `[REDACTED]`; у готовому рядку маскуються email, токен ICS, облікові дані в URL,
 * токени Telegram-ботів і значення секретів з env (`configureLogger`).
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

const REDACT_PATHS = [
  'headers.authorization',
  'headers["x-internal-key"]',
  'headers.cookie',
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

const state: { secrets: RegExp | null; stream: { write(s: string): unknown } } = {
  secrets: null,
  stream: process.stdout,
};

const nodeEnv = process.env.NODE_ENV;
if ((nodeEnv ?? 'development') === 'development' && prettyAvailable()) {
  state.stream = pino.transport({
    target: 'pino-pretty',
    options: {
      colorize: true,
      translateTime: 'SYS:HH:MM:ss.l',
      ignore: 'pid,hostname,service,env,version',
    },
  }) as DestinationStream;
}

/** Логер бота. Рівень і секрети уточнює `configureLogger` після перевірки env. */
export const logger: Logger = pino(
  {
    level: isLogLevel(process.env.LOG_LEVEL) ? process.env.LOG_LEVEL : defaultLogLevel(nodeEnv),
    base: {
      service: 'bot',
      env: process.env.DEPLOY_ENV ?? 'local',
      version: process.env.APP_VERSION ?? packageVersion(),
    },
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
    hooks: { streamWrite: (s) => scrubLogText(s, state.secrets) },
  },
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

/** @internal test-only. Тести: перехоплює вихід логера (уже після редагування); `restore()` повертає як було. */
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
