import { z } from 'zod';

/**
 * Стан внутрішніх і сторонніх сервісів (План 25): `GET /api/health/services` (з `HEALTH_TOKEN`).
 * Стабільний контракт для моніторингу й ботів: нові поля — лише додаються, зміна сенсу — нова
 * `schemaVersion`. `id` сервісу — рядок (а не перелік): нові сервіси з'являються без зміни схеми.
 */
export const HEALTH_SCHEMA_VERSION = 1 as const;

/**
 * Статус сервісу (однаковий для всіх): `ok` — працює; `not_configured` — не підключено (немає
 * ключів/налаштувань, не збій); `down` — лежить; `stale` — зависло / дані застарілі;
 * `degraded` — працює з проблемами; `unknown` — ще не перевірявся або перевірка неможлива.
 */
export const HEALTH_STATUSES = [
  'ok',
  'not_configured',
  'down',
  'stale',
  'degraded',
  'unknown',
] as const;
export type HealthStatus = (typeof HEALTH_STATUSES)[number];

/** Загальний стан: `down` — обов'язковий сервіс не `ok`; `degraded` — збій іншого підключеного. */
export const HEALTH_OVERALL_STATUSES = ['ok', 'degraded', 'down'] as const;
export type HealthOverallStatus = (typeof HEALTH_OVERALL_STATUSES)[number];

/** Статус зі сторінки статусу провайдера (Statuspage чи аналог). */
export const PROVIDER_STATUSES = [
  'operational',
  'degraded',
  'partial_outage',
  'major_outage',
  'maintenance',
  'unknown',
] as const;
export type ProviderStatus = (typeof PROVIDER_STATUSES)[number];

export const HEALTH_SERVICE_KINDS = ['internal', 'external'] as const;
export type HealthServiceKind = (typeof HEALTH_SERVICE_KINDS)[number];

export const HEALTH_ENVS = ['local', 'dev', 'prod'] as const;

export const healthProviderSchema = z.object({
  status: z.enum(PROVIDER_STATUSES),
  /** Сторінка статусу провайдера (для людей). */
  url: z.url({ protocol: /^https$/ }),
  /** Коли статус провайдера востаннє отримано; `null` — ще ні. */
  checkedAt: z.iso.datetime().nullable(),
});
export type HealthProvider = z.infer<typeof healthProviderSchema>;

export const healthServiceSchema = z.object({
  id: z.string().regex(/^[a-z][a-z0-9_]*$/),
  kind: z.enum(HEALTH_SERVICE_KINDS),
  /** Обов'язковий (`mysql`, `redis`, `worker`): не `ok` → загальний `down`. */
  required: z.boolean(),
  status: z.enum(HEALTH_STATUSES),
  latencyMs: z.number().int().nonnegative().nullable(),
  /** Час перевірки; `null` — ще не перевірявся. */
  checkedAt: z.iso.datetime().nullable(),
  /** Коротка причина англійською (без секретів, адрес, токенів і версій); `null` — нема що сказати. */
  message: z.string().max(200).nullable(),
  /** Лише для сторонніх сервісів, де провайдер має публічну сторінку статусу. */
  provider: healthProviderSchema.optional(),
});
export type HealthServiceDto = z.infer<typeof healthServiceSchema>;

export const healthServicesResponseSchema = z.object({
  schemaVersion: z.literal(HEALTH_SCHEMA_VERSION),
  status: z.enum(HEALTH_OVERALL_STATUSES),
  env: z.enum(HEALTH_ENVS),
  /** Версія збірки застосунку (не бібліотек). */
  version: z.string().min(1),
  checkedAt: z.iso.datetime(),
  services: z.array(healthServiceSchema),
});
export type HealthServicesResponse = z.infer<typeof healthServicesResponseSchema>;

const PROBLEM: ReadonlySet<HealthStatus> = new Set(['down', 'stale', 'degraded']);

/**
 * Загальний статус: `down`, якщо будь-який `required` сервіс не `ok`; `degraded`, якщо будь-який
 * інший сервіс `down | stale | degraded`; інакше `ok` (`not_configured` і `unknown` не погіршують).
 */
export function overallHealthStatus(
  services: readonly Pick<HealthServiceDto, 'required' | 'status'>[],
): HealthOverallStatus {
  if (services.some((s) => s.required && s.status !== 'ok')) return 'down';
  if (services.some((s) => !s.required && PROBLEM.has(s.status))) return 'degraded';
  return 'ok';
}

/**
 * WebSocket-канал змін стану (План 25): простір імен Socket.IO `/health` (той самий `HEALTH_TOKEN`
 * — `auth: { token }` у handshake або заголовок `Authorization: Bearer …`).
 */
export const HEALTH_NAMESPACE = '/health';
/** Одразу після підключення: повний стан (той самий формат, що `GET /api/health/services`). */
export const HEALTH_SNAPSHOT_EVENT = 'health.snapshot';
/** Стан відрізняється від попереднього: лише сервіси, що змінилися, і загальний статус. */
export const HEALTH_CHANGED_EVENT = 'health.changed';

export const healthChangeSchema = z.object({
  id: healthServiceSchema.shape.id,
  kind: z.enum(HEALTH_SERVICE_KINDS),
  from: z.enum(HEALTH_STATUSES),
  to: z.enum(HEALTH_STATUSES),
  message: healthServiceSchema.shape.message,
  /**
   * `true` — перший відомий стан після запуску (`unknown` → фактичний), а не справжня зміна:
   * автоматизації не варто сповіщати про нього як про збій чи відновлення.
   */
  startup: z.boolean().optional(),
});
export type HealthChange = z.infer<typeof healthChangeSchema>;

export const healthChangedEventSchema = z.object({
  schemaVersion: z.literal(HEALTH_SCHEMA_VERSION),
  status: z.enum(HEALTH_OVERALL_STATUSES),
  /** Попередній загальний статус; `null` — попереднього ще не було (перший запуск). */
  previousStatus: z.enum(HEALTH_OVERALL_STATUSES).nullable(),
  checkedAt: z.iso.datetime(),
  changes: z.array(healthChangeSchema),
  /** `true` — усі зміни в події стартові (див. `startup` у зміні). */
  startup: z.boolean().optional(),
});
export type HealthChangedEvent = z.infer<typeof healthChangedEventSchema>;

/**
 * «Стан сервісів» в адмінці (План 75): основний простір імен Socket.IO (сесійна кука). Персонал
 * (адмін і власник) просить `admin.health.watch` (відповідь `{ ok }`) — і отримує ті самі
 * `health.changed`, що й простір імен `/health`; `admin.health.unwatch` — відписка.
 */
export const ADMIN_HEALTH_WATCH_EVENT = 'admin.health.watch';
export const ADMIN_HEALTH_UNWATCH_EVENT = 'admin.health.unwatch';
/** Кімната підписаних на зміни стану сторінок адмінки. */
export const ADMIN_HEALTH_ROOM = 'staff:health';
