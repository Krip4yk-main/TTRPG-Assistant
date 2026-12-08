import { Router } from 'express';
import client from 'prom-client';

/**
 * Метрики бекенду у форматі Prometheus (`GET /metrics`, для збирача Кейна через його воротар). Назовні
 * не видно: тунель Cloudflare веде на бекенд лише `/api`, `/socket.io`, `/sitemap.xml` і `/robots.txt`.
 * Окремий реєстр (не глобальний), щоб тести й кілька застосунків в одному процесі не заважали одне одному.
 */
export const metricsRegistry = new client.Registry();
client.collectDefaultMetrics({ register: metricsRegistry, prefix: 'nri_' });

/** Маршрути без збігу (404, сміття від сканерів) — одним значенням, щоб не роздувати мітки. */
export const UNMATCHED_ROUTE = 'unmatched';

const requests = new client.Counter({
  name: 'nri_http_requests_total',
  help: 'HTTP requests by method, route template and status class',
  labelNames: ['method', 'route', 'status'] as const,
  registers: [metricsRegistry],
});

const duration = new client.Histogram({
  name: 'nri_http_request_duration_seconds',
  help: 'HTTP request duration by method and route template',
  labelNames: ['method', 'route'] as const,
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
  registers: [metricsRegistry],
});

/** Кількість відкритих сокетів (Socket.IO) цього процесу; задає `attachRealtime`. */
let socketCount: () => number = () => 0;
export function setSocketCounter(count: () => number): void {
  socketCount = count;
}
new client.Gauge({
  name: 'nri_realtime_sockets',
  help: 'Open Socket.IO connections of this process',
  registers: [metricsRegistry],
  collect() {
    this.set(socketCount());
  },
});

/** Записати завершений запит (викликає журнал запитів). `route` — шаблон або `UNMATCHED_ROUTE`. */
export function observeRequest(
  method: string,
  route: string,
  status: number,
  durationMs: number,
): void {
  requests.inc({ method, route, status: `${Math.floor(status / 100)}xx` });
  duration.observe({ method, route }, durationMs / 1000);
}

/** `GET /metrics` — до лімітів, CSRF і сесії (як перевірка стану). */
export function metricsRouter(): Router {
  const router = Router();
  router.get('/metrics', async (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.type(metricsRegistry.contentType).send(await metricsRegistry.metrics());
  });
  return router;
}
