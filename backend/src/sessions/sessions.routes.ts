import { Router } from 'express';
import { SESSIONS_EARLIER_HEADER } from '@nri/shared';
import type { AppDeps } from '../app.js';
import { requireActive, requireAuth } from '../auth/session.middleware.js';
import { gameId as numericId } from '../games/games.routes.js';
import {
  addSession,
  cancelSession,
  extendSession,
  finishSession,
  listEarlierSessions,
  listGameSessions,
  reload,
  rescheduleSession,
  sendSessionSummary,
  setSessionSummary,
} from './sessions.service.js';
import { markNotHeld } from './not-held.service.js';
import { addPastSession, sessionPeople, updateSessionRecord } from './record.service.js';
import { setRsvp } from './rsvp.js';
import { raiseXCard } from './x-card.js';
import { getSessionAlternatives } from '../scheduling/reschedule.service.js';
import { getSessionWindowSlots } from './start-window.js';

/** Монтується на `/api/games/:id`: список сесій гри й раніші сторінками. */
export function gameSessionsRouter(deps: AppDeps): Router {
  const router = Router({ mergeParams: true });
  const auth = requireAuth(deps);
  router.get('/sessions', auth, requireActive, async (req, res) => {
    const id = numericId((req.params as { id?: string }).id);
    const { items, hasEarlier } = await listGameSessions(deps, req.user!.userId, id);
    // Тіло — масив, як і раніше (закешований старий сайт); «є раніші» — у заголовку. Завжди явно:
    // за незмінного ETag (304) браузер лишив би заголовок попередньої відповіді.
    res.set(SESSIONS_EARLIER_HEADER, hasEarlier ? '1' : '0').json(items);
  });
  // Нова майбутня сесія поза розкладом (модуль чи кампанія; майстер або співмайстер).
  router.post('/sessions', auth, requireActive, async (req, res) => {
    const id = numericId((req.params as { id?: string }).id);
    res.status(201).json(await addSession(deps, req.user!.userId, id, req.body));
  });
  router.get('/sessions/earlier', auth, requireActive, async (req, res) => {
    const id = numericId((req.params as { id?: string }).id);
    res.json(await listEarlierSessions(deps, req.user!.userId, id, req.query));
  });
  // Минулі сесії, зіграні поза сайтом, і кого в них відмітити (План 81, лише майстер).
  router.get('/session-people', auth, requireActive, async (req, res) => {
    const id = numericId((req.params as { id?: string }).id);
    const session = req.query.session === undefined ? null : numericId(req.query.session);
    res.json(await sessionPeople(deps, req.user!.userId, id, session));
  });
  router.post('/past-sessions', auth, requireActive, async (req, res) => {
    const id = numericId((req.params as { id?: string }).id);
    res.status(201).json(await addPastSession(deps, req.user!.userId, id, req.body));
  });
  return router;
}

/** Монтується на `/api/sessions`: дії майстра над окремою сесією, RSVP і X-Card учасника. */
export function sessionsRouter(deps: AppDeps): Router {
  const router = Router();
  const auth = requireAuth(deps);
  const actions = {
    reschedule: rescheduleSession,
    cancel: cancelSession,
    finish: finishSession,
    extend: extendSession,
  } as const;
  for (const [action, run] of Object.entries(actions)) {
    router.post(`/:id/${action}`, auth, requireActive, async (req, res) => {
      res.json(await run(deps, req.user!.userId, numericId(req.params.id), req.body));
    });
  }
  // Проведена сесія: коли була, скільки тривала, хто був — будь-коли (План 81, лише майстер).
  router.put('/:id/record', auth, requireActive, async (req, res) => {
    res.json(await updateSessionRecord(deps, req.user!.userId, numericId(req.params.id), req.body));
  });
  // «Не відбулася» (Плани 80–81, лише майстер); додану вручну минулу сесію видалено — `null`.
  router.post('/:id/not-held', auth, requireActive, async (req, res) => {
    res.json(await markNotHeld(deps, req.user!.userId, numericId(req.params.id)));
  });
  // Підсумок проведеної сесії: змінити й один раз надіслати учасникам (лише майстер).
  router.put('/:id/summary', auth, requireActive, async (req, res) => {
    res.json(await setSessionSummary(deps, req.user!.userId, numericId(req.params.id), req.body));
  });
  router.post('/:id/summary/send', auth, requireActive, async (req, res) => {
    res.json(await sendSessionSummary(deps, req.user!.userId, numericId(req.params.id)));
  });
  // Розумне перенесення: альтернативи на тижні сесії (лише майстер).
  router.get('/:id/alternatives', auth, requireActive, async (req, res) => {
    res.json(await getSessionAlternatives(deps, req.user!.userId, numericId(req.params.id)));
  });
  // Приблизний час: хто може на кожен 30-хв старт у вікні (лише майстер).
  router.get('/:id/window-slots', auth, requireActive, async (req, res) => {
    res.json(await getSessionWindowSlots(deps, req.user!.userId, numericId(req.params.id)));
  });
  router.put('/:id/rsvp', auth, requireActive, async (req, res) => {
    const id = numericId(req.params.id);
    await setRsvp(deps, req.user!.userId, id, req.body);
    res.json(await reload(deps, req.user!.userId, id));
  });
  // X-Card: анонімний сигнал майстру від учасника під час сесії (ліміт — у сервісі).
  router.post('/:id/x-card', auth, requireActive, async (req, res) => {
    await raiseXCard(deps, req.user!.userId, numericId(req.params.id));
    res.status(204).end();
  });
  return router;
}
