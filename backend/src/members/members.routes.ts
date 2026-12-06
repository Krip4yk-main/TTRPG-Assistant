import { Router } from 'express';
import type { AppDeps } from '../app.js';
import { requireActive, requireAuth } from '../auth/session.middleware.js';
import { gameId as numericId } from '../games/games.routes.js';
import {
  banMember,
  kickMember,
  leaveGame,
  listGameBans,
  listLeftMembers,
  listMembers,
  markBriefed,
  setCoGm,
  unbanMember,
} from './members.service.js';

/** Монтується на `/api/games/:id`: склад, вихід, виключення, бан у грі та його зняття. */
export function gameMembersRouter(deps: AppDeps): Router {
  const router = Router({ mergeParams: true });
  const auth = requireAuth(deps);
  const id = (req: { params: unknown }) => numericId((req.params as { id?: string }).id);

  router.get('/members', auth, requireActive, async (req, res) => {
    res.json(await listMembers(deps, req.user!.userId, id(req)));
  });
  router.get('/members/left', auth, requireActive, async (req, res) => {
    res.json(await listLeftMembers(deps, req.user!.userId, id(req)));
  });
  router.post('/leave', auth, requireActive, async (req, res) => {
    await leaveGame(deps, req.user!.userId, id(req), req.body);
    res.status(204).end();
  });
  router.post('/members/:publicId/co-gm', auth, requireActive, async (req, res) => {
    await setCoGm(deps, req.user!.userId, id(req), String(req.params.publicId), req.body);
    res.status(204).end();
  });
  router.post('/members/:publicId/briefed', auth, requireActive, async (req, res) => {
    await markBriefed(deps, req.user!.userId, id(req), String(req.params.publicId));
    res.status(204).end();
  });
  router.post('/members/:publicId/kick', auth, requireActive, async (req, res) => {
    await kickMember(deps, req.user!.userId, id(req), String(req.params.publicId));
    res.status(204).end();
  });
  router.post('/members/:publicId/ban', auth, requireActive, async (req, res) => {
    await banMember(deps, req.user!.userId, id(req), String(req.params.publicId));
    res.status(204).end();
  });
  router.get('/bans', auth, requireActive, async (req, res) => {
    res.json(await listGameBans(deps, req.user!.userId, id(req)));
  });
  router.delete('/bans/:publicId', auth, requireActive, async (req, res) => {
    await unbanMember(deps, req.user!.userId, id(req), String(req.params.publicId));
    res.status(204).end();
  });
  return router;
}
