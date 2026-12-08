import { randomUUID } from 'node:crypto';
import type { Request, RequestHandler } from 'express';
import { logger } from '../lib/logger.js';
import { observeRequest, UNMATCHED_ROUTE } from './metrics.js';

declare module 'express-serve-static-core' {
  interface Request {
    /** Ідентифікатор запиту: з валідного `X-Request-Id` або згенерований; повертається в заголовку. */
    reqId?: string;
  }
}

export const REQUEST_ID_HEADER = 'X-Request-Id';
/** Приймаємо лише короткі безпечні ідентифікатори (UUID, ULID, id проксі); решта — новий UUID. */
const VALID_REQUEST_ID = /^[A-Za-z0-9._:-]{8,128}$/;
/** Часті опитування моніторингу — на рівні debug, щоб не засмічувати info. */
const QUIET_ROUTES = new Set(['/api/health', '/api/health/live']);

/** Сегменти з числовим id → `:id`; довші за 24 символи або довгі непрозорі з цифрами (токени) → `:token`. */
function maskSegments(path: string): string {
  return path
    .split('/')
    .map((seg) => {
      if (/^\d+$/.test(seg)) return ':id';
      if (seg.length > 24) return ':token';
      if (seg.length >= 16 && /^[A-Za-z0-9_.~-]+$/.test(seg) && /\d/.test(seg)) return ':token';
      return seg;
    })
    .join('/');
}

/**
 * Шаблон маршруту, а не сирий URL: `req.baseUrl` фіксується в момент збігу маршруту
 * (після помилки Express уже скидає його), числові сегменти бази — `:id`. Без збігу
 * (404, відповідь з ліміту/CSRF) — шлях без query з замаскованими id і токенами.
 */
function trackRoute(req: Request): () => { template: string; matched: boolean } {
  let matched: string | undefined;
  let current: unknown;
  Object.defineProperty(req, 'route', {
    configurable: true,
    enumerable: true,
    get: () => current,
    set: (route: { path?: unknown } | undefined) => {
      current = route;
      if (route && typeof route.path === 'string') {
        const joined = `${maskSegments(req.baseUrl)}${route.path === '/' ? '' : route.path}`;
        matched = joined || '/';
      }
    },
  });
  return () =>
    matched !== undefined
      ? { template: matched, matched: true }
      : { template: maskSegments(req.path), matched: false };
}

/** Лог кожного HTTP-запиту після відповіді: метод, шаблон маршруту, статус, тривалість, reqId, userId. */
export function requestLogger(): RequestHandler {
  return (req, res, next) => {
    const incoming = req.get(REQUEST_ID_HEADER);
    const reqId = incoming && VALID_REQUEST_ID.test(incoming) ? incoming : randomUUID();
    req.reqId = reqId;
    res.setHeader(REQUEST_ID_HEADER, reqId);
    const route = trackRoute(req);
    const started = process.hrtime.bigint();
    let done = false;
    const finish = (): void => {
      if (done) return;
      done = true;
      const durationMs = Math.round(Number(process.hrtime.bigint() - started) / 1e5) / 10;
      const status = res.statusCode;
      const { template, matched } = route();
      observeRequest(req.method, matched ? template : UNMATCHED_ROUTE, status, durationMs);
      const fields = {
        reqId,
        method: req.method,
        route: template,
        status,
        durationMs,
        ...(req.user ? { userId: req.user.userId } : {}),
        ...(res.writableFinished ? {} : { aborted: true }),
      };
      // 4xx — звичайна поведінка клієнтів (401 гостя на /api/me тощо), не попередження.
      if (status >= 500) logger.error(fields, 'http request');
      else if (QUIET_ROUTES.has(template)) logger.debug(fields, 'http request');
      else logger.info(fields, 'http request');
    };
    res.once('finish', finish);
    res.once('close', finish);
    next();
  };
}
