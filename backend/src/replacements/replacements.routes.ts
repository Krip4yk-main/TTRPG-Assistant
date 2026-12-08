import { Router } from 'express';
import type { AppDeps } from '../app.js';
import { requireActive, requireAuth } from '../auth/session.middleware.js';
import { gameId as numericId } from '../games/games.routes.js';
import { callReplacement, replacementStatus } from './replacements.service.js';

/** Монтується на `/api/sessions`: «Покликати на заміну» (План 74) — майстер чи співмайстер. */
export function replacementsRouter(deps: AppDeps): Router {
  const router = Router();
  const auth = requireAuth(deps);
  router.get('/:id/replacement', auth, requireActive, async (req, res) => {
    res.json(await replacementStatus(deps, req.user!.userId, numericId(req.params.id)));
  });
  router.post('/:id/replacement', auth, requireActive, async (req, res) => {
    res.json(await callReplacement(deps, req.user!.userId, numericId(req.params.id)));
  });
  return router;
}
