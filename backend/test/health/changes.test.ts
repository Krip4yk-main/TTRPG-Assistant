import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  healthChangedEventSchema,
  type HealthChangedEvent,
  type HealthServicesResponse,
  type HealthStatus,
} from '@nri/shared';
import type { Env } from '../../src/config/env.js';
import { logger } from '../../src/lib/logger.js';
import { writeWorkerProgress } from '../../src/jobs/liveness.js';
import { diffSnapshot, HEALTH_PREVIOUS_KEY } from '../../src/health/changes.js';
import { BOT_HEARTBEAT_KEY, HEALTH_RESULTS_KEY } from '../../src/health/model.js';
import {
  createHealthMonitor,
  HEALTH_TRIGGER_KEY_PREFIX,
  type HealthMonitor,
} from '../../src/health/monitor.js';
import { pollOnce } from '../../src/health/poller.js';
import { recordBotHeartbeat } from '../../src/health/snapshot.js';
import { closeDeps, testDeps } from '../helpers.js';
import { FAKE_TG_TOKEN, FULL_ENV, stubFetch, stubTls, type Handler } from './stubs.js';

const base = await testDeps();
const { redis } = base;

beforeEach(async () => {
  await redis.flushdb();
  await writeWorkerProgress(redis);
  vi.spyOn(logger, 'info').mockImplementation(() => logger);
  vi.spyOn(logger, 'warn').mockImplementation(() => logger);
  vi.spyOn(logger, 'error').mockImplementation(() => logger);
});
const monitors: HealthMonitor[] = [];
afterEach(async () => {
  for (const m of monitors.splice(0)) await m.stop();
  vi.restoreAllMocks();
});
afterAll(async () => {
  await redis.flushdb();
  await closeDeps(base);
});

// ---------- diffSnapshot ----------

let tick = 0;
function snap(
  statuses: Record<string, HealthStatus>,
  overall: HealthServicesResponse['status'] = 'ok',
  message: string | null = null,
): HealthServicesResponse {
  tick += 1000;
  return {
    schemaVersion: 1,
    status: overall,
    env: 'local',
    version: 'test',
    checkedAt: new Date(Date.now() + tick).toISOString(),
    services: Object.entries(statuses).map(([id, status]) => ({
      id,
      kind: id === 'mysql' ? ('internal' as const) : ('external' as const),
      required: id === 'mysql',
      status,
      latencyMs: 1,
      checkedAt: null,
      message,
    })),
  };
}

describe('diffSnapshot', () => {
  it('first ever state: every service unknown → actual, marked startup', async () => {
    const ev = await diffSnapshot(redis, snap({ mysql: 'ok', discord_api: 'ok' }));
    expect(healthChangedEventSchema.parse(ev)).toEqual(ev);
    expect(ev).toMatchObject({ status: 'ok', previousStatus: null, startup: true });
    expect(ev!.changes).toEqual([
      { id: 'mysql', kind: 'internal', from: 'unknown', to: 'ok', message: null, startup: true },
      {
        id: 'discord_api',
        kind: 'external',
        from: 'unknown',
        to: 'ok',
        message: null,
        startup: true,
      },
    ]);
  });

  it('same statuses → silence (message and latency changes do not count)', async () => {
    await diffSnapshot(redis, snap({ mysql: 'ok', discord_api: 'degraded' }, 'degraded', 'a'));
    expect(
      await diffSnapshot(redis, snap({ mysql: 'ok', discord_api: 'degraded' }, 'degraded', 'b')),
    ).toBeNull();
  });

  it('a real change: only changed services, overall status and its previous value', async () => {
    await diffSnapshot(redis, snap({ mysql: 'ok', discord_api: 'ok' }));
    const ev = await diffSnapshot(
      redis,
      snap({ mysql: 'ok', discord_api: 'down' }, 'degraded', 'timeout'),
    );
    expect(ev).toEqual({
      schemaVersion: 1,
      status: 'degraded',
      previousStatus: 'ok',
      checkedAt: expect.any(String),
      changes: [
        { id: 'discord_api', kind: 'external', from: 'ok', to: 'down', message: 'timeout' },
      ],
    });
  });

  it('a snapshot older than the stored one is ignored (no flip-flop between instances)', async () => {
    const older = snap({ mysql: 'ok' });
    const newer = snap({ mysql: 'down' }, 'down');
    await diffSnapshot(redis, newer);
    expect(await diffSnapshot(redis, older)).toBeNull();
    expect(await redis.hget(HEALTH_PREVIOUS_KEY, 'mysql')).toBe('down');
  });

  it('concurrent identical diffs produce exactly one event', async () => {
    await diffSnapshot(redis, snap({ mysql: 'ok' }));
    const s = snap({ mysql: 'down' }, 'down');
    const results = await Promise.all([1, 2, 3, 4].map(() => diffSnapshot(redis, s)));
    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it('first comparison of a process: unknown → actual is startup; later it is a real change', async () => {
    await diffSnapshot(redis, snap({ discord_api: 'unknown' }));
    const first = await diffSnapshot(redis, snap({ discord_api: 'ok' }), { firstOfProcess: true });
    expect(first!.changes[0]).toMatchObject({ from: 'unknown', to: 'ok', startup: true });
    await diffSnapshot(redis, snap({ discord_api: 'unknown' }));
    const later = await diffSnapshot(redis, snap({ discord_api: 'ok' }));
    expect(later!.changes[0]!.startup).toBeUndefined();
    expect(later!.startup).toBeUndefined();
  });
});

// ---------- монітор ----------

function monitorDeps(over: Partial<Env> = {}, routes: Record<string, Handler> = {}) {
  const fetch = stubFetch(routes);
  const events: HealthChangedEvent[] = [];
  const env: Env = { ...base.env, ...FULL_ENV, ...over };
  return {
    deps: {
      ...base,
      env,
      healthProbes: { fetch, tls: stubTls() },
      emit: (e: HealthChangedEvent) => events.push(e),
    },
    fetch,
    events,
  };
}

function monitor(d: ReturnType<typeof monitorDeps>, opts = {}) {
  const m = createHealthMonitor(d.deps, { readyAfterMs: 60_000, ...opts });
  monitors.push(m);
  return m;
}

const getMeKey = `api.telegram.org/bot${FAKE_TG_TOKEN}/getMe`;

describe('health monitor', () => {
  it('does not compare before the first poll round (no false changes from old results)', async () => {
    const d = monitorDeps();
    const m = monitor(d);
    expect(await m.evaluate()).toBeNull();
    expect(await redis.exists(HEALTH_PREVIOUS_KEY)).toBe(0);
    expect(d.events).toEqual([]);
  });

  it('after a round: startup event once, then silence; a restart (new monitor) stays silent', async () => {
    const d = monitorDeps();
    await recordBotHeartbeat(redis);
    await pollOnce(d.deps);
    const m = monitor(d);
    m.markReady();
    const first = await m.evaluate();
    expect(first!.startup).toBe(true);
    expect(first!.changes.every((c) => c.startup && c.from === 'unknown')).toBe(true);
    expect(await m.evaluate()).toBeNull();

    // «Перезапуск»: новий процес, попередній стан — у Redis.
    const restarted = monitor(d);
    restarted.markReady();
    expect(await restarted.evaluate()).toBeNull();
    expect(d.events).toHaveLength(1);
  });

  it('trigger runs the check out of band and broadcasts the change', async () => {
    const d = monitorDeps();
    await recordBotHeartbeat(redis);
    await pollOnce(d.deps);
    const m = monitor(d);
    m.markReady();
    await m.evaluate();
    d.events.length = 0;

    d.fetch.routes[getMeKey] = () => new Response('bad gateway', { status: 502 });
    expect(await m.trigger('telegram_bot_api')).toBe(true);
    expect(d.events).toHaveLength(1);
    expect(d.events[0]).toMatchObject({
      status: 'degraded',
      previousStatus: 'ok',
      changes: [{ id: 'telegram_bot_api', from: 'ok', to: 'down', message: 'HTTP 502' }],
    });
    expect(JSON.stringify(d.events)).not.toContain(FAKE_TG_TOKEN);
  });

  it('duplicate triggers within 10 s are suppressed (also across instances)', async () => {
    const d = monitorDeps();
    const a = monitor(d);
    const b = monitor(d);
    const results = await Promise.all([
      a.trigger('discord_api'),
      a.trigger('discord_api'),
      b.trigger('discord_api'),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(d.fetch.calls.filter((c) => c === 'discord.com/api/v10/gateway')).toHaveLength(1);
    const ttl = await redis.pttl(`${HEALTH_TRIGGER_KEY_PREFIX}discord_api`);
    expect(ttl).toBeGreaterThan(9_000);
    expect(ttl).toBeLessThanOrEqual(10_000);
    // Інший сервіс — свій ліміт.
    expect(await a.trigger('internet_outbound')).toBe(true);
    // Через 10 с — знову можна.
    await redis.del(`${HEALTH_TRIGGER_KEY_PREFIX}discord_api`);
    expect(await b.trigger('discord_api')).toBe(true);
  });

  it('unknown ids are ignored; a live service trigger only re-evaluates', async () => {
    const d = monitorDeps();
    const m = monitor(d);
    m.markReady();
    expect(await m.trigger('nope')).toBe(false);
    expect(await m.trigger('mysql')).toBe(true);
    expect(d.fetch.calls).toEqual([]);
  });

  it('bot heartbeat lost → bot trigger → health.changed ok → down', async () => {
    const d = monitorDeps();
    await recordBotHeartbeat(redis);
    await pollOnce(d.deps);
    const m = monitor(d, { botWatchMs: 50 });
    m.markReady();
    await m.evaluate();
    d.events.length = 0;
    // Перше спостереження watch'а (ok), потім сигнал пропадає.
    await new Promise((r) => setTimeout(r, 120));
    await redis.del(BOT_HEARTBEAT_KEY);
    await vi.waitFor(() => expect(d.events).toHaveLength(1), { timeout: 2_000 });
    expect(d.events[0]!.changes).toEqual([
      {
        id: 'bot',
        kind: 'internal',
        from: 'ok',
        to: 'down',
        message: 'no heartbeat received',
      },
    ]);
  });

  it('no events and no secrets in logs of a change', async () => {
    const info = vi.spyOn(logger, 'info').mockImplementation(() => logger);
    const d = monitorDeps({}, { [getMeKey]: () => new Response('x', { status: 503 }) });
    await pollOnce(d.deps);
    const m = monitor(d);
    m.markReady();
    await m.evaluate();
    const logged = JSON.stringify(info.mock.calls);
    expect(logged).toContain('health: state changed');
    expect(logged).not.toContain(FAKE_TG_TOKEN);
    expect(logged).not.toContain('cloudflarestorage');
    expect(await redis.hlen(HEALTH_RESULTS_KEY)).toBeGreaterThan(0);
  });
});
