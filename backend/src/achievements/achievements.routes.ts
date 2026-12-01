import { Router } from 'express';
import type { AppDeps } from '../app.js';
import { requireActive, requireAuth } from '../auth/session.middleware.js';
import { resolveViewer } from '../games/games.service.js';
import { requireStaff } from '../moderation/permissions.js';
import {
  adminAchievements,
  myAchievements,
  setAchievementRevoked,
  updateAchievementSettings,
  userAchievementsList,
} from './achievements.service.js';

/** Монтується на `/api/me/achievements`. */
export function myAchievementsRouter(deps: AppDeps): Router {
  const router = Router();
  const auth = requireAuth(deps);
  router.get('/', auth, async (req, res) => {
    res.json(await myAchievements(deps, req.user!.userId));
  });
  router.put('/settings', auth, requireActive, async (req, res) => {
    res.json(await updateAchievementSettings(deps, req.user!.userId, req.body));
  });
  return router;
}

/** Монтується на `/api/users`: публічний перелік (сховано — 404). */
export function userAchievementsRouter(deps: AppDeps): Router {
  const router = Router();
  router.get('/:publicId/achievements', async (req, res) => {
    const viewer = await resolveViewer(deps, req.user);
    res.json(await userAchievementsList(deps, String(req.params.publicId), viewer));
  });
  return router;
}

/** Монтується на `/api/admin/users`: перегляд і відкликання за накрутку (модератор+). */
export function adminAchievementsRouter(deps: AppDeps): Router {
  const router = Router();
  const mod = [requireAuth(deps), requireStaff('moderator')];
  router.get('/:publicId/achievements', ...mod, async (req, res) => {
    res.json(
      await adminAchievements(deps.db, { role: req.user!.role }, String(req.params.publicId)),
    );
  });
  router.post('/:publicId/achievements/:key/revoke', ...mod, async (req, res) => {
    const { publicId, key } = req.params;
    res.json(
      await setAchievementRevoked(
        deps,
        req.user!.userId,
        String(publicId),
        String(key),
        true,
        req.body,
      ),
    );
  });
  router.post('/:publicId/achievements/:key/restore', ...mod, async (req, res) => {
    const { publicId, key } = req.params;
    res.json(
      await setAchievementRevoked(deps, req.user!.userId, String(publicId), String(key), false),
    );
  });
  return router;
}
