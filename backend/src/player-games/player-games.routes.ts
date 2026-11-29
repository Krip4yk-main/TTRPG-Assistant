import { Router } from 'express';
import type { AppDeps } from '../app.js';
import { requireActive, requireAuth } from '../auth/session.middleware.js';
import { getPlayerArchive, getPlayerGames } from './player-games.service.js';

/** Монтується на `/api/me/player-games`: «Мої ігри» гравця. */
export function playerGamesRouter(deps: AppDeps): Router {
  const router = Router();
  const auth = requireAuth(deps);
  router.get('/', auth, requireActive, async (req, res) => {
    res.json(await getPlayerGames(deps, req.user!.userId));
  });
  router.get('/archive', auth, requireActive, async (req, res) => {
    res.json(await getPlayerArchive(deps, req.user!.userId, req.query));
  });
  return router;
}
