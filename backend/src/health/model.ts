import type { HealthServiceKind, HealthStatus, ProviderStatus } from '@nri/shared';
import type { Env } from '../config/env.js';
import type { Redis } from '../redis/client.js';
import type { ProviderId } from './providers.js';
import type { TlsProbe } from './tls.js';

/** Як часто фоновий опитувач перевіряє сервіси (не частіше 1 разу на хвилину на сервіс). */
export const HEALTH_POLL_EVERY_MS = 60_000;
/** Жорсткий ліміт кожної перевірки опитувача. */
export const POLL_CHECK_TIMEOUT_MS = 3_000;
/** Відповідь повільніша за це — `degraded`. */
export const HEALTH_DEGRADED_LATENCY_MS = 1_500;
/** Сторінки статусу провайдерів — не частіше разу на 5 хв. */
export const PROVIDER_REFRESH_MS = 5 * 60_000;
/** Бекап старший за це — `stale`. */
export const BACKUP_STALE_MS = 26 * 3_600_000;
/**
 * Архів логів: Vector вивантажує пачку не частіше разу на годину (`batch.timeout_secs: 3600`) і
 * ЛИШЕ коли є рядки — тихий інстанс (ніч, мало запитів) може годинами нічого не вивантажувати.
 * Тож `stale` — лише понад 26 год без жодного файлу (доба тиші + запас), як і для бекапу.
 */
export const LOGS_ARCHIVE_STALE_MS = 26 * 3_600_000;
/** Скільки останніх діб (`date=РРРР-ММ-ДД/`) переглядаємо: покриває ≥ 48 год, більше за поріг. */
export const LOGS_ARCHIVE_DAYS = 3;
/** Бот шле сигнал життя кожні 30 с; без сигналу понад 90 с — `down`. */
export const BOT_HEARTBEAT_STALE_MS = 90_000;
/** Сертифікат: менше стількох днів — `degraded`. */
export const TLS_WARN_DAYS = 14;
/**
 * Результат опитувача старший за це (опитувач зупинився / усі інстанси впали) — `unknown`:
 * старому знімку не віримо.
 */
export const POLLED_RESULT_MAX_AGE_MS = 3 * HEALTH_POLL_EVERY_MS;

/** Redis: hash «id сервісу → JSON останнього результату опитувача». */
export const HEALTH_RESULTS_KEY = 'nri:health:services';
/** Redis: hash «id провайдера → JSON статусу зі сторінки статусу». */
export const HEALTH_PROVIDERS_KEY = 'nri:health:providers';
/** Redis: останній сигнал життя бота (epoch ms). */
export const BOT_HEARTBEAT_KEY = 'nri:health:bot:heartbeat';
export const BOT_HEARTBEAT_TTL_S = 86_400;
/** Redis: лок раунду опитування — кілька інстансів бекенду не множать звернення до сторонніх API. */
export const HEALTH_POLL_LOCK_KEY = 'nri:health:poll:lock';

/** Результат однієї перевірки (без часу — його ставить виконавець). */
export type CheckResult = {
  status: HealthStatus;
  latencyMs: number | null;
  /** Коротко англійською; без секретів, адрес, токенів, версій. */
  message: string | null;
};

/** Збережений результат (опитувач → Redis → знімок). */
export type StoredResult = CheckResult & { checkedAt: string };

export type ProviderSnapshot = { status: ProviderStatus; checkedAt: string };

/** Мережевий транспорт (тести підставляють заглушку). */
export type HealthFetch = (url: string, init?: RequestInit) => Promise<Response>;

/** Що отримує перевірка. */
export type CheckContext = {
  env: Env;
  redis: Redis;
  fetch: HealthFetch;
  tls: TlsProbe;
  /** Обривається на таймауті перевірки. */
  signal: AbortSignal;
  /** Спільний результат у межах одного раунду (напр. перелік бакета для `backup` і `backup_storage`). */
  memo<T>(key: string, fn: () => Promise<T>): Promise<T>;
};

/**
 * Запис реєстру. `source`: `live` — рахується під час запиту (дешево: БД/Redis, як `/api/health`);
 * `polled` — лише фоновий опитувач, ендпоінт читає результат із Redis.
 */
export type ServiceDef = {
  id: string;
  kind: HealthServiceKind;
  required: boolean;
  source: 'live' | 'polled';
  /**
   * Коли сервіс «не підключений» (явне правило для кожного): `false` → `not_configured`,
   * жодних мережевих перевірок і опитування сторінки статусу провайдера.
   */
  isConfigured(env: Env): boolean;
  /** Не підключений — не показувати зовсім (не потрібен там, де його немає з волі розгортання). */
  hideWhenNotConfigured?: boolean;
  /** Перевірка (для `polled`); має поважати `ctx.signal`. */
  check?(ctx: CheckContext): Promise<CheckResult>;
  /** Провайдер зі сторінкою статусу (id із `PROVIDERS`), якщо є. */
  provider?(env: Env): ProviderId | null;
};

export const result = (
  status: HealthStatus,
  message: string | null = null,
  latencyMs: number | null = null,
): CheckResult => ({ status, latencyMs, message });
