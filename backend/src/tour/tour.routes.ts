import { Router } from 'express';
import { tourActionSchema } from '@nri/shared';
import type { AppDeps } from '../app.js';
import { requireActive, requireAuth } from '../auth/session.middleware.js';
import { changeTour, getTour } from './tour.service.js';

/** Монтується на `/api/me/tour`: навчання нового користувача (План 35). */
export function tourRouter(deps: AppDeps): Router {
  const router = Router();
  const auth = requireAuth(deps);
  router.get('/', auth, requireActive, async (req, res) => {
    res.json(await getTour(deps, req.user!.userId));
  });
  router.post('/', auth, requireActive, async (req, res) => {
    const { action } = tourActionSchema.parse(req.body);
    res.json(await changeTour(deps, req.user!.userId, action));
  });
  return router;
}
