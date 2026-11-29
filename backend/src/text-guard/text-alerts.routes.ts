import { Router } from 'express';
import type { AppDeps } from '../app.js';
import { requireActive, requireAuth } from '../auth/session.middleware.js';
import { gameId as numericId } from '../games/games.routes.js';
import { requireStaff } from '../moderation/permissions.js';
import {
  checkPrivateText,
  decideTextAlert,
  listMyTextAlerts,
  listTextAlerts,
  markMyFalseAlarm,
} from './text-alerts.service.js';

const idOf = (req: { params: unknown }) => numericId((req.params as { id?: string }).id);

/** Монтується на `/api/me/text-alerts`: попередження автора й «Хибна тривога». */
export function myTextAlertsRouter(deps: AppDeps): Router {
  const router = Router();
  router.use(requireAuth(deps), requireActive);
  router.get('/', async (req, res) => {
    res.json(await listMyTextAlerts(deps, req.user!.userId));
  });
  router.post('/:id/false-alarm', async (req, res) => {
    await markMyFalseAlarm(deps, req.user!.userId, idOf(req));
    res.status(204).end();
  });
  return router;
}

/** Монтується на `/api/text-check`: перевірка особистого тексту без збереження. */
export function textCheckRouter(deps: AppDeps): Router {
  const router = Router();
  router.post('/', requireAuth(deps), requireActive, (req, res) => {
    res.json(checkPrivateText(req.body));
  });
  return router;
}

/** Монтується на `/api/admin/text-alerts`: черга «Тексти» (модератор+). */
export function adminTextAlertsRouter(deps: AppDeps): Router {
  const router = Router();
  router.use(requireAuth(deps), requireStaff('moderator'));
  router.get('/', async (req, res) => {
    const { userId, role } = req.user!;
    res.json(await listTextAlerts(deps, { userId, role }, req.query));
  });
  router.post('/:id', async (req, res) => {
    const { userId, role } = req.user!;
    res.json(await decideTextAlert(deps, { userId, role }, idOf(req), req.body));
  });
  return router;
}
