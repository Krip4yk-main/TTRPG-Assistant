import type { HealthChangedEvent, HealthServicesResponse } from '@nri/shared';
import type { Db } from '../db/client.js';
import { logger } from '../lib/logger.js';
import { diffSnapshot } from './changes.js';
import { createInternalProbe } from './internal-probe.js';
import { HEALTH_POLL_EVERY_MS } from './model.js';
import { runServiceCheck, type HealthPollerDeps } from './poller.js';
import { getService } from './registry.js';
import { buildHealthSnapshot, checkBot } from './snapshot.js';

/** Позачергова перевірка одного сервісу — не частіше разу на стільки (придушення дублікатів). */
export const HEALTH_TRIGGER_DEDUP_MS = 10_000;
/** Як часто монітор дивиться на сигнал життя бота (дешеве читання з Redis). */
export const BOT_WATCH_EVERY_MS = 15_000;
/** Redis: маркер придушення позачергової перевірки сервісу (`…:<id>`, TTL 10 с). */
export const HEALTH_TRIGGER_KEY_PREFIX = 'nri:health:trigger:';

export type HealthMonitorDeps = HealthPollerDeps & {
  db: Db;
  /** Розсилка `health.changed` (простір імен `/health`, через Redis-адаптер — на всі інстанси). */
  emit?: (event: HealthChangedEvent) => void;
};

export type HealthMonitorOptions = {
  dedupMs?: number;
  botWatchMs?: number;
  /**
   * Порівняння починається після першого власного раунду опитувача (`markReady`) або, якщо
   * раунди робить інший інстанс, через стільки після старту: до того результати в Redis можуть
   * бути застарілими й дали б хибні зміни.
   */
  readyAfterMs?: number;
};

export type HealthMonitor = {
  /**
   * Тригер позачергової перевірки сервісу (збій у роботі застосунку, внутрішня перевірка
   * `/api/health`, бекап, сигнал життя бота): не частіше разу на 10 с на сервіс (між інстансами —
   * через Redis). Перевіряє сервіс (для `polled`) і одразу порівнює стан. Ніколи не відхиляється;
   * `true` — перевірку виконано (не придушено).
   */
  trigger(id: string): Promise<boolean>;
  /** Порівняти поточний стан із попереднім і розіслати `health.changed`, якщо є зміни. */
  evaluate(): Promise<HealthChangedEvent | null>;
  /** Повний поточний знімок (формат `GET /api/health/services`), без мережевих звернень. */
  snapshot(): Promise<HealthServicesResponse>;
  /** Опитувач завершив раунд — можна порівнювати. */
  markReady(): void;
  stop(): Promise<void>;
};

/**
 * Монітор змін стану (План 25, Task 2) — ЄДИНЕ місце порівняння й розсилки `health.changed`.
 * Працює поруч із опитувачем у кожному інстансі; попередній стан — у Redis (`diffSnapshot`),
 * порівняння атомарне, тож кілька інстансів не дублюють подій.
 */
export function createHealthMonitor(
  deps: HealthMonitorDeps,
  {
    dedupMs = HEALTH_TRIGGER_DEDUP_MS,
    botWatchMs = BOT_WATCH_EVERY_MS,
    readyAfterMs = HEALTH_POLL_EVERY_MS + 10_000,
  }: HealthMonitorOptions = {},
): HealthMonitor {
  const probe = createInternalProbe(deps);
  let stopped = false;
  let ready = false;
  let evaluatedOnce = false;
  const pending = new Set<Promise<unknown>>();
  const track = <T>(p: Promise<T>): Promise<T> => {
    pending.add(p);
    void p.finally(() => pending.delete(p)).catch(() => {});
    return p;
  };

  async function snapshot(): Promise<HealthServicesResponse> {
    const { internal } = await probe.read();
    return buildHealthSnapshot(deps, internal);
  }

  async function runEvaluate(): Promise<HealthChangedEvent | null> {
    try {
      const snap = await snapshot();
      const event = await diffSnapshot(deps.redis, snap, { firstOfProcess: !evaluatedOnce });
      evaluatedOnce = true;
      if (!event) return null;
      logger.info(
        {
          status: event.status,
          previousStatus: event.previousStatus,
          changes: event.changes.map((c) => `${c.id}:${c.from}->${c.to}`),
          startup: event.startup ?? false,
        },
        'health: state changed',
      );
      deps.emit?.(event);
      return event;
    } catch (err) {
      logger.warn(
        { errName: err instanceof Error ? err.name : 'unknown' },
        'health: change evaluation failed',
      );
      return null;
    }
  }

  // Послідовно в межах процесу; запити під час порівняння зливаються в одне наступне.
  let running: Promise<HealthChangedEvent | null> | null = null;
  let queued: Promise<HealthChangedEvent | null> | null = null;
  function evaluate(): Promise<HealthChangedEvent | null> {
    if (!ready || stopped) return Promise.resolve(null);
    if (queued) return queued;
    if (!running) {
      running = track(runEvaluate()).finally(() => (running = null));
      return running;
    }
    queued = running.then(() => {
      queued = null;
      running = track(runEvaluate()).finally(() => (running = null));
      return running;
    });
    return queued;
  }

  async function runTrigger(id: string): Promise<boolean> {
    const def = getService(id);
    if (!def || stopped) return false;
    try {
      const got = await deps.redis.set(
        `${HEALTH_TRIGGER_KEY_PREFIX}${id}`,
        '1',
        'PX',
        dedupMs,
        'NX',
      );
      if (got !== 'OK') return false;
      // `live` (mysql/redis/worker/bot) рахує сам знімок; `polled` — перевіряємо зараз.
      if (def.source === 'polled') await runServiceCheck(deps, id);
      await evaluate();
      return true;
    } catch (err) {
      logger.warn(
        { service: id, errName: err instanceof Error ? err.name : 'unknown' },
        'health: triggered check failed',
      );
      return false;
    }
  }

  // Сигнал життя бота пропав (або повернувся) — тригер `bot`.
  let lastBot: string | null = null;
  const botTimer = setInterval(() => {
    if (stopped || !getService('bot')?.isConfigured(deps.env)) return;
    void track(
      checkBot(deps.redis).then((res) => {
        if (lastBot !== null && res.status !== lastBot) void track(runTrigger('bot'));
        lastBot = res.status;
      }),
    ).catch(() => {});
  }, botWatchMs);
  botTimer.unref();

  const readyTimer = setTimeout(() => {
    ready = true;
  }, readyAfterMs);
  readyTimer.unref();

  return {
    trigger: (id) => track(runTrigger(id)),
    evaluate,
    snapshot,
    markReady() {
      ready = true;
      clearTimeout(readyTimer);
    },
    async stop() {
      stopped = true;
      clearInterval(botTimer);
      clearTimeout(readyTimer);
      while (pending.size > 0) await Promise.allSettled([...pending]);
    },
  };
}
