import { Router } from 'express';
import { profileInputSchema } from '@nri/shared';
import type { AppDeps } from '../app.js';
import { requireActive, requireAuth } from '../auth/session.middleware.js';
import { gameId } from '../games/games.routes.js';
import { resolveViewer } from '../games/games.service.js';
import {
  getOwnProfile,
  getProfileGamesPage,
  getPublicProfile,
  setProfileGameHidden,
  updateProfile,
} from './profiles.service.js';

/** Монтується на `/api/me/profile`. */
export function profileRouter(deps: AppDeps): Router {
  const router = Router();
  const auth = requireAuth(deps);
  router.get('/', auth, async (req, res) => {
    res.json(await getOwnProfile(deps, req.user!.userId));
  });
  router.patch('/', auth, requireActive, async (req, res) => {
    const patch = profileInputSchema.parse(req.body);
    res.json(await updateProfile(deps, req.user!.userId, patch));
  });
  return router;
}

/** Монтується на `/api/users`. Публічний. */
export function publicUsersRouter(deps: AppDeps): Router {
  const router = Router();
  router.get('/:publicId', async (req, res) => {
    const viewer = await resolveViewer(deps, req.user);
    res.json(await getPublicProfile(deps, String(req.params.publicId), viewer));
  });
  // Наступні сторінки ігор профілю (План 77).
  router.get('/:publicId/games', async (req, res) => {
    const viewer = await resolveViewer(deps, req.user);
    res.json(await getProfileGamesPage(deps, String(req.params.publicId), viewer, req.query));
  });
  return router;
}

/** Монтується на `/api/me/history`: сховати/показати гру в історії власного профілю. */
export function profileHistoryRouter(deps: AppDeps): Router {
  const router = Router();
  const auth = requireAuth(deps);
  router.put('/:gameId/hidden', auth, requireActive, async (req, res) => {
    await setProfileGameHidden(deps, req.user!.userId, gameId(req.params.gameId), true);
    res.status(204).end();
  });
  router.delete('/:gameId/hidden', auth, requireActive, async (req, res) => {
    await setProfileGameHidden(deps, req.user!.userId, gameId(req.params.gameId), false);
    res.status(204).end();
  });
  return router;
}
