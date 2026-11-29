import { Router } from 'express';
import { z } from 'zod';
import type { AppDeps } from '../app.js';
import { requireActive, requireAuth } from '../auth/session.middleware.js';
import {
  createSavedSearch,
  deleteSavedSearch,
  listSavedSearches,
  updateSavedSearch,
} from './saved-searches.service.js';

const idSchema = z.coerce.number().int().positive();

/** Монтується на `/api/me/saved-searches`: власні збережені фільтри; кожна зміна повертає список. */
export function savedSearchesRouter(deps: AppDeps): Router {
  const router = Router();
  const auth = requireAuth(deps);
  router.get('/', auth, requireActive, async (req, res) => {
    res.json(await listSavedSearches(deps, req.user!.userId));
  });
  router.post('/', auth, requireActive, async (req, res) => {
    res.status(201).json(await createSavedSearch(deps, req.user!.userId, req.body));
  });
  router.patch('/:id', auth, requireActive, async (req, res) => {
    const id = idSchema.parse(req.params.id);
    res.json(await updateSavedSearch(deps, req.user!.userId, id, req.body));
  });
  router.delete('/:id', auth, requireActive, async (req, res) => {
    res.json(await deleteSavedSearch(deps, req.user!.userId, idSchema.parse(req.params.id)));
  });
  return router;
}
