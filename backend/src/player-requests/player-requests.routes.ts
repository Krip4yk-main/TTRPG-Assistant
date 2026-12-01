import { Router } from 'express';
import { z } from 'zod';
import type { AppDeps } from '../app.js';
import { requireActive, requireAuth } from '../auth/session.middleware.js';
import { gameId } from '../games/games.routes.js';
import { declineInvite, invitePlayer, myInvite } from './invites.service.js';
import { listPlayers } from './players.service.js';
import { myRequest, pauseRequest, removeRequest, saveRequest } from './requests.service.js';

/** Монтується на `/api/me/looking`: свій запит. */
export function lookingRouter(deps: AppDeps): Router {
  const router = Router();
  const auth = [requireAuth(deps), requireActive];
  router.get('/', ...auth, async (req, res) => {
    res.json(await myRequest(deps, req.user!.userId));
  });
  router.put('/', ...auth, async (req, res) => {
    res.json(await saveRequest(deps, req.user!.userId, req.body));
  });
  router.post('/pause', ...auth, async (req, res) => {
    res.json(await pauseRequest(deps, req.user!.userId));
  });
  router.delete('/', ...auth, async (req, res) => {
    res.json(await removeRequest(deps, req.user!.userId));
  });
  return router;
}

const listQuery = z.object({ gameId: z.coerce.number().int().positive().optional() });
const inviteBody = z.object({ gameId: z.number().int().positive() }).strict();

/** Монтується на `/api/players`: список майстрові й запрошення. */
export function playersRouter(deps: AppDeps): Router {
  const router = Router();
  const auth = [requireAuth(deps), requireActive];
  router.get('/', ...auth, async (req, res) => {
    const { gameId: wanted } = listQuery.parse(req.query);
    res.json(await listPlayers(deps, req.user!.userId, wanted ?? null));
  });
  router.post('/:publicId/invite', ...auth, async (req, res) => {
    const { gameId: target } = inviteBody.parse(req.body);
    await invitePlayer(deps, req.user!.userId, String(req.params.publicId), target);
    res.status(204).end();
  });
  return router;
}

/** Монтується на `/api/games`: моє запрошення на гру. */
export function gameInviteRouter(deps: AppDeps): Router {
  const router = Router();
  const auth = [requireAuth(deps), requireActive];
  router.get('/:id/invite', ...auth, async (req, res) => {
    res.json(await myInvite(deps, req.user!.userId, gameId(req.params.id)));
  });
  router.delete('/:id/invite', ...auth, async (req, res) => {
    res.json(await declineInvite(deps, req.user!.userId, gameId(req.params.id)));
  });
  return router;
}
