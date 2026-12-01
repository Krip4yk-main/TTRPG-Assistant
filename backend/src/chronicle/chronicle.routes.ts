import { Router } from 'express';
import { z } from 'zod';
import type { AppDeps } from '../app.js';
import { requireActive, requireAuth } from '../auth/session.middleware.js';
import { gameId } from '../games/games.routes.js';
import { chronicle } from './chronicle.service.js';
import { playAgainView, setPlayAgain } from './play-again.service.js';

const query = z.object({ year: z.coerce.number().int().min(2000).max(2200).optional() });

/** Монтується на `/api/me/chronicle`: лише своє. */
export function chronicleRouter(deps: AppDeps): Router {
  const router = Router();
  router.get('/', requireAuth(deps), requireActive, async (req, res) => {
    const { year } = query.parse(req.query);
    res.json(await chronicle(deps, req.user!.userId, year ?? null));
  });
  return router;
}

/** Монтується на `/api/games`. */
export function playAgainRouter(deps: AppDeps): Router {
  const router = Router();
  const auth = [requireAuth(deps), requireActive];
  router.get('/:id/play-again', ...auth, async (req, res) => {
    res.json(await playAgainView(deps, req.user!.userId, gameId(req.params.id)));
  });
  router.put('/:id/play-again', ...auth, async (req, res) => {
    res.json(await setPlayAgain(deps, req.user!.userId, gameId(req.params.id), true));
  });
  router.delete('/:id/play-again', ...auth, async (req, res) => {
    res.json(await setPlayAgain(deps, req.user!.userId, gameId(req.params.id), false));
  });
  return router;
}
