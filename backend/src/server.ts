import './config/dotenv.js';
import { loadEnv, logSecrets } from './config/env.js';
import type { AppDeps } from './app.js';
import { createHttpServer } from './http-server.js';
import { missingLegalEnv } from './http/public-config.js';
import { createDb } from './db/client.js';
import { createRedis } from './redis/client.js';
import { registerJobs } from './jobs/index.js';
import { startWorker, type Worker } from './jobs/worker.js';
import { startHealthPoller, type HealthPoller } from './health/poller.js';
import { createHealthMonitor, type HealthMonitor } from './health/monitor.js';
import { configureLogger, logger } from './lib/logger.js';

const env = loadEnv();
configureLogger({ level: env.LOG_LEVEL, nodeEnv: env.NODE_ENV, secrets: logSecrets(env) });
const { db, pool } = createDb(env.DATABASE_URL);
const redis = createRedis(env.REDIS_URL);
const deps: AppDeps = { env, db, redis };
const httpServer = createHttpServer(deps);
if (env.DEPLOY_ENV === 'prod') {
  const missing = missingLegalEnv(env);
  if (missing.length) logger.warn({ missing }, 'legal details of the owner are not set');
}

const onListen = () => {
  logger.info({ port: env.PORT, host: env.LISTEN_HOST ?? '*' }, `API listening on :${env.PORT}`);
};
if (env.LISTEN_HOST) httpServer.listen(env.PORT, env.LISTEN_HOST, onListen);
else httpServer.listen(env.PORT, onListen);

// Фоновий воркер черги задач (у тестах не запускається — тести викликають runDueJobs).
// ensureRecurring воркер викликає сам у циклі: недоступна на старті БД не валить API.
let worker: Worker | undefined;
// Опитувач стану сервісів (План 25) — поруч із циклом задач, раз на 60 с (лок у Redis між інстансами).
let healthPoller: HealthPoller | undefined;
// Монітор змін (План 25, Task 2): порівняння з попереднім станом і розсилка `health.changed` —
// після кожного раунду опитувача й за тригерами (deps.healthMonitor читають маршрути).
let healthMonitor: HealthMonitor | undefined;
if (env.NODE_ENV !== 'test') {
  registerJobs();
  worker = startWorker(deps);
  const monitor = createHealthMonitor({ ...deps, emit: (ev) => deps.realtime?.emitHealth(ev) });
  healthMonitor = monitor;
  deps.healthMonitor = monitor;
  healthPoller = startHealthPoller(deps, {
    onRound: async () => {
      monitor.markReady();
      await monitor.evaluate();
    },
  });
}

let shuttingDown = false;
const shutdown = async (): Promise<void> => {
  if (shuttingDown) return;
  shuttingDown = true;
  try {
    await worker?.stop(); // чекає поточну задачу, поки БД/Redis/сокети ще доступні
    await healthPoller?.stop();
    await healthMonitor?.stop();
    await deps.realtime?.close(); // закриває й HTTP-сервер
    if (httpServer.listening) await new Promise<void>((r) => httpServer.close(() => r()));
    await redis.quit();
    await pool.end();
  } catch (err) {
    logger.error({ err }, 'shutdown error');
    process.exitCode = 1;
  }
  process.exit();
};
process.on('SIGTERM', () => void shutdown());
process.on('SIGINT', () => void shutdown());
