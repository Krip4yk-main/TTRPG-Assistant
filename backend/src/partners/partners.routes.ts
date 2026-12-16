import { Router } from 'express';
import type { Request, RequestHandler } from 'express';
import type { AppDeps } from '../app.js';
import { requireActive, requireAuth } from '../auth/session.middleware.js';
import { AppError } from '../http/errors.js';
import { resolveViewer } from '../games/games.service.js';
import { gameId as numericId } from '../games/games.routes.js';
import { requireStaff } from '../moderation/permissions.js';
import {
  addQuietWindow,
  deleteQuietWindow,
  setVenueOffersHidden,
  venueOffers,
  answerVenueRequest,
  confirmVenueFresh,
  getGameVenueChoice,
  getOwnedVenue,
  saveVenue,
  setGameVenue,
} from './venues.service.js';
import {
  addPartnerEvent,
  deletePartnerEvent,
  getOwnerPoster,
  getPosterPost,
  publicPoster,
  requestPosterPost,
} from './poster.service.js';
import {
  addRoom,
  addSlot,
  cancelSlotSignup,
  conventionSheets,
  createConvention,
  deleteConvention,
  deleteRoom,
  deleteSlot,
  getConvention,
  listOwnerConventions,
  patchConvention,
  patchSlot,
  signUpSlot,
} from './conventions.service.js';
import {
  addTeamMember,
  createCabinetItem,
  deleteCabinetItem,
  getPartnerCabinet,
  patchCabinetItem,
  patchTeamMember,
  removeTeamMember,
  savePartnerProfile,
} from './partner-cabinet.service.js';
import { followSponsor, sponsorBlock, sponsorStatsCsv } from './sponsor-block.service.js';
import {
  exportFeed,
  followPartnerGame,
  getAdminFeed,
  pullNow,
  rotateFeedKey,
  saveFeedSettings,
  searchPartnerGames,
  setPartnerGameHidden,
} from './game-exchange.service.js';
import { getOwnerWidget, publicWidget, rotateWidgetKey, saveWidget } from './widgets.service.js';
import {
  addEventTable,
  cancelSignup,
  createClubEvent,
  deleteClubEvent,
  deleteEventTable,
  eventAttendance,
  eventDay,
  listClubEvents,
  markCame,
  patchClubEvent,
  patchEventTable,
  publicSchedule,
  signUp,
} from './club-events.service.js';
import {
  answerClubInvite,
  clubOptions,
  getGameClubs,
  inviteClubGm,
  leaveClub,
  listMemberships,
  listOwnedClubs,
  listLiveClubs,
  requestClubMembership,
  answerClubRequest,
  publicClubName,
  removeClubGm,
  setGameClubs,
} from './clubs.service.js';
import {
  createPartnerItem,
  deletePartnerItem,
  followPartnerItem,
  getShopKit,
  patchPartnerItem,
  setShopKitHidden,
} from './partner-items.service.js';
import {
  PARTNERS_BROWSER_TTL_SECONDS,
  adminDtoById,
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
  // Товари крамниці (План 83): відповідь — увесь партнер.
  router.get('/partners/:id/sponsor-stats.csv', ...admin, async (req, res) => {
    const { csv } = await sponsorStatsCsv(deps, req.user!.userId, numericId(req.params.id));
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Cache-Control', 'no-store');
    res.set(
      'Content-Disposition',
      `attachment; filename="sponsor-${numericId(req.params.id)}-stats.csv"`,
    );
    res.send(csv);
  });
  router.post('/partners/:id/items', ...admin, async (req, res) => {
    res
      .status(201)
      .json(await createPartnerItem(deps, req.user!.userId, idOf(req), req.body, adminDtoById));
  });
  router.patch('/partner-items/:id', ...admin, async (req, res) => {
    res.json(await patchPartnerItem(deps, req.user!.userId, idOf(req), req.body, adminDtoById));
  });
  router.delete('/partner-items/:id', ...admin, async (req, res) => {
    res.json(await deletePartnerItem(deps, req.user!.userId, idOf(req), adminDtoById));
  });
  // Обмін іграми (План 93): стрічка партнера, ключ нашої стрічки, приховані ігри.
  router.get('/partners/:id/feed', ...admin, async (req, res) => {
    res.json(await getAdminFeed(deps, idOf(req)));
  });
  router.put('/partners/:id/feed', ...admin, async (req, res) => {
    res.json(await saveFeedSettings(deps, idOf(req), req.body));
  });
  router.post('/partners/:id/feed/key', ...admin, async (req, res) => {
    res.json(await rotateFeedKey(deps, idOf(req)));
  });
  router.post('/partners/:id/feed/pull', ...admin, async (req, res) => {
    res.json(await pullNow(deps, idOf(req)));
  });
  router.put('/partner-games/:id/hidden', ...admin, async (req, res) => {
    const hidden = (req.body as { hidden?: unknown } | undefined)?.hidden;
    if (typeof hidden !== 'boolean') throw new AppError(400, 'VALIDATION');
    await setPartnerGameHidden(deps, idOf(req), hidden);
    res.status(204).end();
  });
  return router;
}

/**
 * «Що потрібно для гри» (План 83), монтується на `/api`: блок на сторінці гри (без входу теж),
 * і перемикач майстра. Перехід на товар — `partnerItemGoRouter` (до CSRF і сесії).
 */
export function shopKitRouter(deps: AppDeps): Router {
  const router = Router();
  router.get('/games/:id/shop-kit', async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    const viewer = await resolveViewer(deps, req.user);
    res.json(await getShopKit(deps, viewer, numericId(req.params.id)));
  });
  router.put('/games/:id/shop-kit', requireAuth(deps), requireActive, async (req, res) => {
    const viewer = (await resolveViewer(deps, req.user))!;
    res.json(await setShopKitHidden(deps, viewer, numericId(req.params.id), req.body));
  });
  return router;
}

/** Боти й перевірки посилань (прев'ю в месенджерах) — не переходи людей. */
const CLICK_ROBOT =
  /bot|crawl|spider|preview|lighthouse|facebookexternalhit|whatsapp|slack|discord/i;

/**
 * `GET /api/partner-items/:id/go` (План 83): 302 на сайт крамниці + лічильник дня. Змонтований
 * до CSRF і сесії: без cookie й без жодного ідентифікатора того, хто перейшов.
 */
export function partnerItemGoRouter(deps: AppDeps, limiter: RequestHandler): Router {
  const router = Router();
  router.get('/api/partner-items/:id/go', limiter, async (req, res) => {
    // Рахуємо лише справжні переходи: не HEAD, не боти й не попереднє завантаження браузера.
    const ua = req.get('user-agent') ?? '';
    const purpose = `${req.get('sec-purpose') ?? ''} ${req.get('purpose') ?? ''}`;
    const count = req.method === 'GET' && !CLICK_ROBOT.test(ua) && !/prefetch/i.test(purpose);
    const url = await followPartnerItem(deps, numericId(req.params.id), count);
    if (!url) {
      res.status(404).json({ error: { code: 'NOT_FOUND' } });
      return;
    }
    res.set('Cache-Control', 'no-store');
    res.set('X-Robots-Tag', 'noindex');
    res.redirect(302, url);
  });
  return router;
}

/**
 * Клуби (План 84), монтується на `/api` після сесії: власник клубу керує майстрами, майстер
 * відповідає на запрошення й обирає клуби для своїх ігор.
 */
export function clubsRouter(deps: AppDeps): Router {
  const router = Router();
  const auth = [requireAuth(deps), requireActive];
  const idOf = (req: { params: { id?: string } }) => numericId(req.params.id);

  router.get('/clubs/mine', ...auth, async (req, res) => {
    res.json(await listOwnedClubs(deps, req.user!.userId));
  });
  router.post('/clubs/:id/gms', ...auth, async (req, res) => {
    res.json(await inviteClubGm(deps, req.user!.userId, idOf(req), req.body));
  });
  router.delete('/clubs/:id/gms/:publicId', ...auth, async (req, res) => {
    res.json(await removeClubGm(deps, req.user!.userId, idOf(req), String(req.params.publicId)));
  });
  router.get('/clubs/memberships', ...auth, async (req, res) => {
    res.json(await listMemberships(deps, req.user!.userId));
  });
  router.post('/clubs/:id/accept', ...auth, async (req, res) => {
    res.json(await answerClubInvite(deps, req.user!.userId, idOf(req), true));
  });
  router.post('/clubs/:id/decline', ...auth, async (req, res) => {
    res.json(await answerClubInvite(deps, req.user!.userId, idOf(req), false));
  });
  router.delete('/clubs/:id/membership', ...auth, async (req, res) => {
    res.json(await leaveClub(deps, req.user!.userId, idOf(req)));
  });
  router.get('/clubs/live', ...auth, async (req, res) => {
    res.json(await listLiveClubs(deps, req.user!.userId));
  });
  router.post('/clubs/:id/request', ...auth, async (req, res) => {
    res.json(await requestClubMembership(deps, req.user!.userId, idOf(req)));
  });
  router.post('/clubs/:id/gms/:publicId/:answer', ...auth, async (req, res) => {
    const answer = String(req.params.answer);
    if (answer !== 'accept' && answer !== 'decline') throw new AppError(404, 'NOT_FOUND');
    res.json(
      await answerClubRequest(
        deps,
        req.user!.userId,
        idOf(req),
        String(req.params.publicId),
        answer === 'accept',
      ),
    );
  });
  router.get('/clubs/options', ...auth, async (req, res) => {
    res.json(await clubOptions(deps, req.user!.userId));
  });
  // Після /clubs/mine|memberships|options: ті самі шляхи з іменем не мають сюди потрапити.
  router.get('/clubs/:id', async (req, res) => {
    res.json(await publicClubName(deps, idOf(req)));
  });
  router.get('/games/:id/clubs', ...auth, async (req, res) => {
    res.json(await getGameClubs(deps, req.user!.userId, idOf(req)));
  });
  router.put('/games/:id/clubs', ...auth, async (req, res) => {
    res.json(await setGameClubs(deps, req.user!.userId, idOf(req), req.body));
  });
  return router;
}

/** `YYYY-MM-DD` із шляху; інше — 404. */
const dateParam = (raw: unknown): string => {
  const s = String(raw);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new AppError(404, 'NOT_FOUND');
  return s;
};

/**
 * Ігротеки (План 85), монтується на `/api` після сесії: керування — власнику клубу, розклад і
 * день — усім (без входу теж), запис — тим, хто ввійшов.
 */
export function clubEventsRouter(deps: AppDeps): Router {
  const router = Router();
  const auth = [requireAuth(deps), requireActive];
  const idOf = (req: { params: { id?: string } }) => numericId(req.params.id);

  router.get('/events', async (_req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json(await publicSchedule(deps));
  });
  router.get('/events/:id/:date', async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    res.json(await eventDay(deps, req.user?.userId, idOf(req), dateParam(req.params.date)));
  });
  router.post('/club-event-tables/:id/signups', ...auth, async (req, res) => {
    res.json(await signUp(deps, req.user!.userId, idOf(req), req.body));
  });
  router.delete('/club-event-tables/:id/signups/:date', ...auth, async (req, res) => {
    res.json(await cancelSignup(deps, req.user!.userId, idOf(req), dateParam(req.params.date)));
  });

  router.get('/clubs/:id/events', ...auth, async (req, res) => {
    res.json(await listClubEvents(deps, req.user!.userId, idOf(req)));
  });
  router.post('/clubs/:id/events', ...auth, async (req, res) => {
    res.status(201).json(await createClubEvent(deps, req.user!.userId, idOf(req), req.body));
  });
  router.patch('/club-events/:id', ...auth, async (req, res) => {
    res.json(await patchClubEvent(deps, req.user!.userId, idOf(req), req.body));
  });
  router.delete('/club-events/:id', ...auth, async (req, res) => {
    res.json(await deleteClubEvent(deps, req.user!.userId, idOf(req)));
  });
  router.post('/club-events/:id/tables', ...auth, async (req, res) => {
    res.status(201).json(await addEventTable(deps, req.user!.userId, idOf(req), req.body));
  });
  router.patch('/club-event-tables/:id', ...auth, async (req, res) => {
    res.json(await patchEventTable(deps, req.user!.userId, idOf(req), req.body));
  });
  router.delete('/club-event-tables/:id', ...auth, async (req, res) => {
    res.json(await deleteEventTable(deps, req.user!.userId, idOf(req)));
  });
  router.get('/club-events/:id/days/:date', ...auth, async (req, res) => {
    res.json(await eventAttendance(deps, req.user!.userId, idOf(req), dateParam(req.params.date)));
  });
  router.put('/club-events/:id/days/:date/came', ...auth, async (req, res) => {
    res.json(
      await markCame(deps, req.user!.userId, idOf(req), dateParam(req.params.date), req.body),
    );
  });
  return router;
}

/** Заклади (План 86), монтується на `/api` після сесії. */
export function venuesRouter(deps: AppDeps): Router {
  const router = Router();
  const auth = [requireAuth(deps), requireActive];
  const idOf = (req: { params: { id?: string } }) => numericId(req.params.id);

  router.get('/clubs/:id/venue', ...auth, async (req, res) => {
    res.json(await getOwnedVenue(deps, req.user!.userId, idOf(req)));
  });
  router.put('/clubs/:id/venue', ...auth, async (req, res) => {
    res.json(await saveVenue(deps, req.user!.userId, idOf(req), req.body));
  });
  router.post('/clubs/:id/venue/fresh', ...auth, async (req, res) => {
    res.json(await confirmVenueFresh(deps, req.user!.userId, idOf(req)));
  });
  router.post('/clubs/:id/venue/requests/:gameId', ...auth, async (req, res) => {
    res.json(
      await answerVenueRequest(
        deps,
        req.user!.userId,
        idOf(req),
        numericId(req.params.gameId),
        req.body,
      ),
    );
  });
  router.post('/clubs/:id/venue/quiet', ...auth, async (req, res) => {
    res.json(await addQuietWindow(deps, req.user!.userId, idOf(req), req.body));
  });
  router.delete('/clubs/:id/venue/quiet/:windowId', ...auth, async (req, res) => {
    res.json(
      await deleteQuietWindow(deps, req.user!.userId, idOf(req), numericId(req.params.windowId)),
    );
  });
  router.post('/games/:id/venue-offers', async (req, res) => {
    res.json(await venueOffers(deps, req.user?.userId, idOf(req), req.body));
  });
  router.put('/games/:id/venue-offers', ...auth, async (req, res) => {
    res.json(await setVenueOffersHidden(deps, req.user!.userId, idOf(req), req.body));
  });
  router.get('/games/:id/venue', ...auth, async (req, res) => {
    res.json(await getGameVenueChoice(deps, req.user!.userId, idOf(req)));
  });
  router.put('/games/:id/venue', ...auth, async (req, res) => {
    res.json(await setGameVenue(deps, req.user!.userId, idOf(req), req.body));
  });
  return router;
}

/** Афіша партнерів (План 88), монтується на `/api` після сесії. */
export function posterRouter(deps: AppDeps): Router {
  const router = Router();
  const auth = [requireAuth(deps), requireActive];
  const idOf = (req: { params: { id?: string } }) => numericId(req.params.id);

  router.get('/poster', async (_req, res) => {
    res.json(await publicPoster(deps));
  });
  router.get('/clubs/:id/poster', ...auth, async (req, res) => {
    res.json(await getOwnerPoster(deps, req.user!.userId, idOf(req)));
  });
  router.post('/clubs/:id/poster', ...auth, async (req, res) => {
    res.json(await addPartnerEvent(deps, req.user!.userId, idOf(req), req.body));
  });
  router.delete('/clubs/:id/poster/:eventId', ...auth, async (req, res) => {
    res.json(
      await deletePartnerEvent(deps, req.user!.userId, idOf(req), numericId(req.params.eventId)),
    );
  });
  const admin = [requireAuth(deps), requireStaff('admin')];
  router.get('/admin/poster-post', ...admin, async (req, res) => {
    res.json(await getPosterPost(deps, req.user!.userId));
  });
  router.post('/admin/poster-post', ...admin, async (req, res) => {
    res.json(await requestPosterPost(deps, req.user!.userId));
  });
  return router;
}

/**
 * Публічні дані віджета (План 89): з будь-якого сайту (CORS `*`, без cookie), до CSRF і сесії.
 * Кеш 5 хв; покази — число за день, без жодного ідентифікатора того, хто дивиться.
 */
export function widgetPublicRouter(deps: AppDeps, limiter: RequestHandler): Router {
  const router = Router();
  router.options('/api/widget/:key', (_req, res) => {
    res.set('Access-Control-Allow-Origin', '*');
    res.set('Access-Control-Allow-Methods', 'GET');
    res.set('Access-Control-Max-Age', '86400');
    res.status(204).end();
  });
  router.get('/api/widget/:key', limiter, async (req, res) => {
    res.set('Access-Control-Allow-Origin', '*');
    res.set('Cross-Origin-Resource-Policy', 'cross-origin');
    res.set('X-Robots-Tag', 'noindex');
    const ua = req.get('user-agent') ?? '';
    const count = req.method === 'GET' && !CLICK_ROBOT.test(ua) && req.query.preview === undefined;
    const dto = await publicWidget(deps, String(req.params.key), count);
    if (!dto) {
      res.set('Cache-Control', 'no-store');
      res.status(404).json({ error: { code: 'NOT_FOUND' } });
      return;
    }
    res.set('Cache-Control', 'public, max-age=300');
    res.json(dto);
  });
  return router;
}

/** Віджет для власника партнера (План 89), монтується на `/api` після сесії. */
export function widgetOwnerRouter(deps: AppDeps): Router {
  const router = Router();
  const auth = [requireAuth(deps), requireActive];
  const idOf = (req: { params: { id?: string } }) => numericId(req.params.id);
  router.get('/clubs/:id/widget', ...auth, async (req, res) => {
    res.json(await getOwnerWidget(deps, req.user!.userId, idOf(req)));
  });
  router.put('/clubs/:id/widget', ...auth, async (req, res) => {
    res.json(await saveWidget(deps, req.user!.userId, idOf(req), req.body));
  });
  router.post('/clubs/:id/widget/key', ...auth, async (req, res) => {
    res.json(await rotateWidgetKey(deps, req.user!.userId, idOf(req)));
  });
  return router;
}

/**
 * Блок «Спонсор сайту» (План 90): спонсор дня й перехід на його сайт. До CSRF і сесії, без
 * cookie; покази й переходи — числа за день (не боти, не HEAD, не попереднє завантаження).
 */
export function sponsorBlockRouter(deps: AppDeps, limiter: RequestHandler): Router {
  const router = Router();
  const human = (req: Request) =>
    req.method === 'GET' &&
    !CLICK_ROBOT.test(req.get('user-agent') ?? '') &&
    !/prefetch/i.test(`${req.get('sec-purpose') ?? ''} ${req.get('purpose') ?? ''}`);
  router.get('/api/sponsor-block', limiter, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json(await sponsorBlock(deps, human(req)));
  });
  router.get('/api/sponsor-block/:id/go', limiter, async (req, res) => {
    const url = await followSponsor(deps, numericId(req.params.id), human(req));
    if (!url) {
      res.status(404).json({ error: { code: 'NOT_FOUND' } });
      return;
    }
    res.set('Cache-Control', 'no-store');
    res.set('X-Robots-Tag', 'noindex');
    res.redirect(302, url);
  });
  return router;
}

/** Конвенти (План 91), монтується на `/api` після сесії. */
export function conventionsRouter(deps: AppDeps): Router {
  const router = Router();
  const auth = [requireAuth(deps), requireActive];
  const idOf = (req: { params: { id?: string } }) => numericId(req.params.id);
  const me = (req: { user?: { userId: number } }) => req.user!.userId;

  router.get('/clubs/:id/conventions', ...auth, async (req, res) => {
    res.json(await listOwnerConventions(deps, me(req), idOf(req)));
  });
  router.post('/clubs/:id/conventions', ...auth, async (req, res) => {
    res.json(await createConvention(deps, me(req), idOf(req), req.body));
  });
  router.get('/conventions/:id', async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    res.json(await getConvention(deps, req.user?.userId, idOf(req)));
  });
  router.patch('/conventions/:id', ...auth, async (req, res) => {
    res.json(await patchConvention(deps, me(req), idOf(req), req.body));
  });
  router.delete('/conventions/:id', ...auth, async (req, res) => {
    await deleteConvention(deps, me(req), idOf(req));
    res.status(204).end();
  });
  router.get('/conventions/:id/sheets', ...auth, async (req, res) => {
    const day = req.query.day ? dateParam(String(req.query.day)) : null;
    res.json(await conventionSheets(deps, me(req), idOf(req), day));
  });
  router.post('/conventions/:id/rooms', ...auth, async (req, res) => {
    res.json(await addRoom(deps, me(req), idOf(req), req.body));
  });
  router.delete('/convention-rooms/:id', ...auth, async (req, res) => {
    res.json(await deleteRoom(deps, me(req), idOf(req)));
  });
  router.post('/conventions/:id/slots', ...auth, async (req, res) => {
    res.json(await addSlot(deps, me(req), idOf(req), req.body));
  });
  router.patch('/convention-slots/:id', ...auth, async (req, res) => {
    res.json(await patchSlot(deps, me(req), idOf(req), req.body));
  });
  router.delete('/convention-slots/:id', ...auth, async (req, res) => {
    res.json(await deleteSlot(deps, me(req), idOf(req)));
  });
  router.post('/convention-slots/:id/signups', ...auth, async (req, res) => {
    res.json(await signUpSlot(deps, me(req), idOf(req)));
  });
  router.delete('/convention-slots/:id/signups', ...auth, async (req, res) => {
    res.json(await cancelSlotSignup(deps, me(req), idOf(req)));
  });
  return router;
}

/** Кабінет партнера (План 92), монтується на `/api` після сесії. */
export function partnerCabinetRouter(deps: AppDeps): Router {
  const router = Router();
  const auth = [requireAuth(deps), requireActive];
  const idOf = (req: { params: { id?: string } }) => numericId(req.params.id);
  const me = (req: { user?: { userId: number } }) => req.user!.userId;

  router.get('/partner-cabinet', ...auth, async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    res.json(await getPartnerCabinet(deps, me(req)));
  });
  router.put('/partner-cabinet/:id/profile', ...auth, async (req, res) => {
    res.json(await savePartnerProfile(deps, me(req), idOf(req), req.body));
  });
  router.post('/partner-cabinet/:id/team', ...auth, async (req, res) => {
    res.json(await addTeamMember(deps, me(req), idOf(req), req.body));
  });
  router.patch('/partner-cabinet/:id/team/:publicId', ...auth, async (req, res) => {
    res.json(
      await patchTeamMember(deps, me(req), idOf(req), String(req.params.publicId), req.body),
    );
  });
  router.delete('/partner-cabinet/:id/team/:publicId', ...auth, async (req, res) => {
    const dto = await removeTeamMember(deps, me(req), idOf(req), String(req.params.publicId));
    res.json({ partner: dto });
  });
  router.post('/partner-cabinet/:id/items', ...auth, async (req, res) => {
    res.json(await createCabinetItem(deps, me(req), idOf(req), req.body));
  });
  router.patch('/partner-cabinet/items/:id', ...auth, async (req, res) => {
    res.json(await patchCabinetItem(deps, me(req), idOf(req), req.body));
  });
  router.delete('/partner-cabinet/items/:id', ...auth, async (req, res) => {
    res.json(await deleteCabinetItem(deps, me(req), idOf(req)));
  });
  return router;
}

/**
 * Обмін іграми (План 93), до CSRF і сесії, без cookie: наша стрічка для партнера за ключем і
 * перехід на чужу гру (302 + лічильник дня, без жодного ідентифікатора того, хто перейшов).
 */
export function exchangePublicRouter(deps: AppDeps, limiter: RequestHandler): Router {
  const router = Router();
  router.get('/api/exchange/:key/games.json', limiter, async (req, res) => {
    res.set('Access-Control-Allow-Origin', '*');
    res.set('Cross-Origin-Resource-Policy', 'cross-origin');
    res.set('X-Robots-Tag', 'noindex');
    const dto = await exportFeed(deps, String(req.params.key), req.method === 'GET');
    if (!dto) {
      res.set('Cache-Control', 'no-store');
      res.status(404).json({ error: { code: 'NOT_FOUND' } });
      return;
    }
    res.set('Cache-Control', 'private, max-age=300');
    res.json(dto);
  });
  router.get('/api/partner-games/:id/go', limiter, async (req, res) => {
    const ua = req.get('user-agent') ?? '';
    const purpose = `${req.get('sec-purpose') ?? ''} ${req.get('purpose') ?? ''}`;
    const count = req.method === 'GET' && !CLICK_ROBOT.test(ua) && !/prefetch/i.test(purpose);
    const url = await followPartnerGame(deps, numericId(req.params.id), count);
    if (!url) {
      res.status(404).json({ error: { code: 'NOT_FOUND' } });
      return;
    }
    res.set('Cache-Control', 'no-store');
    res.set('X-Robots-Tag', 'noindex');
    res.redirect(302, url);
  });
  return router;
}

/** Чужі ігри в пошуку (План 93), монтується на `/api` після сесії, як і пошук ігор. */
export function partnerGamesRouter(deps: AppDeps): Router {
  const router = Router();
  router.post('/partner-games/search', async (req, res) => {
    res.json(await searchPartnerGames(deps, req.user, req.body));
  });
  return router;
}
