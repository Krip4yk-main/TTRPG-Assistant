import { Router } from 'express';
import type { RequestHandler } from 'express';
import type { AppDeps } from '../app.js';
import { requireAuth } from '../auth/session.middleware.js';
import { gameId as numericId } from '../games/games.routes.js';
import { requireStaff } from '../moderation/permissions.js';
import {
  SPONSORS_BROWSER_TTL_SECONDS,
  createSponsor,
  deleteSponsor,
  getPublicSponsors,
  listAdminSponsors,
  moveSponsor,
  patchSponsor,
  setSponsorStatus,
} from './sponsors.service.js';

/**
 * `GET /api/sponsors` — публічний список (лише опубліковані). Без сесії й CSRF-cookie
 * (відповідь кешована публічно, тож `Set-Cookie` у ній неприпустимий); змонтований до CSRF і
 * сесії, під загальним лімітом запитів.
 */
export function publicSponsorsRouter(deps: AppDeps, limiter: RequestHandler): Router {
  const router = Router();
  router.get('/api/sponsors', limiter, async (_req, res) => {
    const dto = await getPublicSponsors(deps);
    res.set('Cache-Control', `public, max-age=${SPONSORS_BROWSER_TTL_SECONDS}`);
    res.json(dto);
  });
  return router;
}

/**
 * Монтується на `/api/admin/sponsors` (адмін+, `sponsors.edit`; модераторам — ні). Роль на
 * маршруті — з кешу сесії; сервіс перевіряє її ще раз за БД. Кожна зміна пишеться в журнал
 * (`sponsors.*`, ціль `sponsor`) і скидає кеш публічного списку.
 */
export function adminSponsorsRouter(deps: AppDeps): Router {
  const router = Router();
  const admin = [requireAuth(deps), requireStaff('admin')];
  const idOf = (req: { params: { id?: string } }) => numericId(req.params.id);

  router.get('/', ...admin, async (req, res) => {
    res.json(await listAdminSponsors(deps, req.user!.userId));
  });
  router.post('/', ...admin, async (req, res) => {
    res.status(201).json(await createSponsor(deps, req.user!.userId, req.body));
  });
  router.patch('/:id', ...admin, async (req, res) => {
    res.json(await patchSponsor(deps, req.user!.userId, idOf(req), req.body));
  });
  router.post('/:id/move', ...admin, async (req, res) => {
    res.json(await moveSponsor(deps, req.user!.userId, idOf(req), req.body));
  });
  router.post('/:id/publish', ...admin, async (req, res) => {
    res.json(await setSponsorStatus(deps, req.user!.userId, idOf(req), 'published'));
  });
  router.post('/:id/unpublish', ...admin, async (req, res) => {
    res.json(await setSponsorStatus(deps, req.user!.userId, idOf(req), 'draft'));
  });
  router.delete('/:id', ...admin, async (req, res) => {
    await deleteSponsor(deps, req.user!.userId, idOf(req));
    res.status(204).end();
  });
  return router;
}
