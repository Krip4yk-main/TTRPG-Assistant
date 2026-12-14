import { type HttpInterceptorFn } from '@angular/common/http';
import { inject } from '@angular/core';
import { TRAFFIC_HEADER } from '@nri/shared';
import { TrafficOrigin } from './traffic-origin';

/** Додає джерело переходу до дій (не-GET) на нашому API: сервер рахує реєстрації, ігри тощо. */
export const trafficInterceptor: HttpInterceptorFn = (req, next) => {
  if (req.method === 'GET' || !req.url.startsWith('/api/')) return next(req);
  const { source } = inject(TrafficOrigin);
  return next(source ? req.clone({ setHeaders: { [TRAFFIC_HEADER]: source } }) : req);
};
