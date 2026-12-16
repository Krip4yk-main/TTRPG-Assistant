import { Router } from 'express';
import type { RequestHandler } from 'express';
import type { AppDeps } from '../app.js';
import { requireAuth } from '../auth/session.middleware.js';
import { gameId as numericId } from '../games/games.routes.js';
import { requireStaff } from '../moderation/permissions.js';
import {
  PARTNERS_BROWSER_TTL_SECONDS,
  createPartner,
  createPartnership,
  deletePartner,
  deletePartnership,
  getPublicPartners,
  listAdminPartners,
  patchPartner,
  patchPartnership,
} from './partners.service.js';

/**
 * `GET /api/partners` — партнери з живою співпрацею (План 82). Без сесії й CSRF-cookie
 * (відповідь кешована публічно), змонтований до CSRF і сесії, під загальним лімітом запитів.
 */
export function publicPartnersRouter(deps: AppDeps, limiter: RequestHandler): Router {
  const router = Router();
  router.get('/api/partners', limiter, async (_req, res) => {
    const dto = await getPublicPartners(deps);
    res.set('Cache-Control', `public, max-age=${PARTNERS_BROWSER_TTL_SECONDS}`);
    res.json(dto);
  });
  return router;
}

/**
 * Монтується на `/api/admin` (адмін+, `partners.edit`): `/partners…` і `/partnerships/:id`.
 * Роль на маршруті — з кешу сесії; сервіс перевіряє її ще раз за БД. Кожна зміна — у журналі.
 */
export function adminPartnersRouter(deps: AppDeps): Router {
  const router = Router();
  const admin = [requireAuth(deps), requireStaff('admin')];
  const idOf = (req: { params: { id?: string } }) => numericId(req.params.id);

  router.get('/partners', ...admin, async (req, res) => {
    res.json(await listAdminPartners(deps, req.user!.userId));
  });
  router.post('/partners', ...admin, async (req, res) => {
    res.status(201).json(await createPartner(deps, req.user!.userId, req.body));
  });
  router.patch('/partners/:id', ...admin, async (req, res) => {
    res.json(await patchPartner(deps, req.user!.userId, idOf(req), req.body));
  });
  router.delete('/partners/:id', ...admin, async (req, res) => {
    await deletePartner(deps, req.user!.userId, idOf(req));
    res.status(204).end();
  });
  router.post('/partners/:id/partnerships', ...admin, async (req, res) => {
    res.status(201).json(await createPartnership(deps, req.user!.userId, idOf(req), req.body));
  });
  router.patch('/partnerships/:id', ...admin, async (req, res) => {
    res.json(await patchPartnership(deps, req.user!.userId, idOf(req), req.body));
  });
  router.delete('/partnerships/:id', ...admin, async (req, res) => {
    res.json(await deletePartnership(deps, req.user!.userId, idOf(req)));
  });
  return router;
}
