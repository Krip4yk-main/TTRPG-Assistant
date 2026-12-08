import { Router } from 'express';
import type { AppDeps } from '../app.js';
import { requireActive, requireAuth } from '../auth/session.middleware.js';
import { requireStaff } from '../moderation/permissions.js';
import { createInternalProbe } from './internal-probe.js';
import { SERVICES } from './registry.js';
import { buildHealthSnapshot } from './snapshot.js';

/**
 * `/api/admin/health` (План 75) — «Стан сервісів» для адміна й власника: той самий знімок, що й
 * `GET /api/health/services`, але за сесією, без `HEALTH_TOKEN`. `POST /check` — позачергова
 * перевірка всіх опитуваних сервісів (монітор сам придушує частіше ніж раз на 10 с на сервіс).
 */
export function adminHealthRouter(deps: AppDeps): Router {
  const router = Router();
  const probe = createInternalProbe(deps);
  const guard = [requireAuth(deps), requireActive, requireStaff('admin')];

  const snapshot = async () => {
    const { internal } = await probe.read();
    return buildHealthSnapshot(deps, internal);
  };

  router.get('/', ...guard, async (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(await snapshot());
  });

  router.post('/check', ...guard, async (_req, res) => {
    const monitor = deps.healthMonitor;
    if (monitor) {
      const polled = SERVICES.filter((s) => s.source === 'polled' && s.isConfigured(deps.env));
      await Promise.all(polled.map((s) => monitor.trigger(s.id)));
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json(await snapshot());
  });

  return router;
}
