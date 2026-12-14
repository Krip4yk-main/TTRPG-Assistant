import { Router } from 'express';
import { GAME_ACTIONS } from '@nri/shared';
import type { AppDeps } from '../app.js';
import { countAction } from '../marketing/traffic.js';
import { requireActive, requireAuth } from '../auth/session.middleware.js';
import { AppError } from '../http/errors.js';
import { searchGames } from './games.search.js';
import { searchGms } from './games.search-gms.js';
import {
  changeGameKind,
  changeScheduleRule,
  cloneGame,
  createGame,
  getGameView,
  listMyGames,
  myGamesHistory,
  myGamesOverview,
  resolveViewer,
  transitionGame,
  updateGame,
} from './games.service.js';

/** Числовий id з параметра маршруту; інакше 404. */
export function gameId(raw: unknown): number {
  const s = String(raw);
  if (!/^\d{1,15}$/.test(s)) throw new AppError(404, 'NOT_FOUND');
  return Number(s);
}

/** Монтується на `/api/games`. */
export function gamesRouter(deps: AppDeps): Router {
  const router = Router();
  const auth = requireAuth(deps);

  router.post('/', auth, requireActive, async (req, res) => {
    res.status(201).json(await createGame(deps, req.user!.userId, req.body));
  });
  // Публічний пошук; `calendar.mode = 'mine'` вимагає сесії (перевіряє сервіс).
  router.post('/search', async (req, res) => {
    res.json(await searchGames(deps, req.user, req.body));
  });
  // Майстри для фільтра пошуку; доступ і ліміт — як у самого пошуку.
  router.post('/search/gms', async (req, res) => {
    res.json(await searchGms(deps, req.user, req.body));
  });
  router.get('/mine', auth, requireActive, async (req, res) => {
    res.json(await listMyGames(deps, req.user!.userId));
  });
  // Сторінками (План 77): поточні — усі, завершені й скасовані — сторінками.
  router.get('/mine/overview', auth, requireActive, async (req, res) => {
    res.json(await myGamesOverview(deps, req.user!.userId));
  });
  router.get('/mine/history', auth, requireActive, async (req, res) => {
    res.json(await myGamesHistory(deps, req.user!.userId, req.query));
  });
  router.get('/:id', async (req, res) => {
    const viewer = await resolveViewer(deps, req.user);
    res.json(await getGameView(deps, viewer, gameId(req.params.id)));
  });
  router.patch('/:id', auth, requireActive, async (req, res) => {
    res.json(await updateGame(deps, req.user!.userId, gameId(req.params.id), req.body));
  });
  router.post('/:id/clone', auth, requireActive, async (req, res) => {
    res.status(201).json(await cloneGame(deps, req.user!.userId, gameId(req.params.id)));
  });
  router.put('/:id/schedule', auth, requireActive, async (req, res) => {
    const id = gameId(req.params.id);
    res.json(await changeScheduleRule(deps, req.user!.userId, id, req.body, 'schedule'));
  });
  router.post('/:id/convert-to-campaign', auth, requireActive, async (req, res) => {
    const id = gameId(req.params.id);
    res.json(await changeScheduleRule(deps, req.user!.userId, id, req.body, 'convert'));
  });
  router.post('/:id/kind', auth, requireActive, async (req, res) => {
    res.json(await changeGameKind(deps, req.user!.userId, gameId(req.params.id), req.body));
  });
  for (const action of GAME_ACTIONS) {
    router.post(`/:id/${action}`, auth, requireActive, async (req, res) => {
      const id = gameId(req.params.id);
      // Тіло потрібне лише `pause` (`{ reason, note? }`) і `resume` (`{ startsAt, recruit }`).
      const game = await transitionGame(deps, req.user!.userId, id, action, req.body);
      if (action === 'publish') await countAction(deps, req, 'game');
      res.json(game);
    });
  }
  return router;
}
