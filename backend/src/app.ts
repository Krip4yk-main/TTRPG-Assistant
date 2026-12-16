import express from 'express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { z } from 'zod';
import type { Env } from './config/env.js';
import type { Db } from './db/client.js';
import type { Redis } from './redis/client.js';
import { AppError, errorHandler, notFoundHandler } from './http/errors.js';
import type { OAuthProvider } from './auth/providers/oauth.js';
import { authRouter } from './auth/auth.routes.js';
import { DEV_LOGIN_CODE_PATH, devLoginMode } from './auth/dev-login.js';
import { appealsRouter } from './appeals/appeals.routes.js';
import { loadSession, requireActive, requireAuth } from './auth/session.middleware.js';
import { internalRouter } from './internal/internal.routes.js';
import { usersRouter } from './users/users.routes.js';
import { catalogRouter } from './catalog/catalog.routes.js';
import {
  adminAchievementsRouter,
  myAchievementsRouter,
  userAchievementsRouter,
} from './achievements/achievements.routes.js';
import { chronicleRouter, playAgainRouter } from './chronicle/chronicle.routes.js';
import {
  gameInviteRouter,
  lookingRouter,
  playersRouter,
} from './player-requests/player-requests.routes.js';
import { adminCatalogRouter } from './catalog/catalog.admin.routes.js';
import { adminSponsorsRouter, publicSponsorsRouter } from './sponsors/sponsors.routes.js';
import {
  adminPartnersRouter,
  clubsRouter,
  clubEventsRouter,
  venuesRouter,
  posterRouter,
  widgetOwnerRouter,
  conventionsRouter,
  partnerCabinetRouter,
  widgetPublicRouter,
  sponsorBlockRouter,
  partnerItemGoRouter,
  publicPartnersRouter,
  shopKitRouter,
  exchangePublicRouter,
  partnerGamesRouter,
} from './partners/partners.routes.js';
import { getLiveTypes, hasListedPartners, hasLiveShopKit } from './partners/partners.service.js';
import {
  profileHistoryRouter,
  profileRouter,
  publicUsersRouter,
} from './profiles/profiles.routes.js';
import { availabilityRouter } from './availability/availability.routes.js';
import { calendarRouter } from './calendar/calendar.routes.js';
import { calendarFeedPublicRouter, calendarFeedRouter } from './calendar/calendar-feed.routes.js';
import { gamesRouter } from './games/games.routes.js';
import {
  applicationsRouter,
  gameApplicationsRouter,
  myApplicationsRouter,
} from './applications/applications.routes.js';
import { gameMembersRouter } from './members/members.routes.js';
import { blacklistRouter } from './members/blacklist.routes.js';
import { gameSessionsRouter, sessionsRouter } from './sessions/sessions.routes.js';
import { replacementsRouter } from './replacements/replacements.routes.js';
import { adminHealthRouter } from './health/admin-health.routes.js';
import { gameSchedulingRouter, pollsRouter } from './scheduling/scheduling.routes.js';
import { calendarImportRouter } from './scheduling/ical/calendar-import.routes.js';
import type { IcsFetcher } from './scheduling/ical/fetch.js';
import type { FeedFetcher } from './partners/game-exchange.service.js';
import type { IcsParser } from './scheduling/ical/parse-runner.js';
import type { CoverLoader } from './seo/cover-image.js';
import type { ImageUrlChecker } from './http/image-url.js';
import type { HealthProbes } from './health/poller.js';
import type { HealthMonitor } from './health/monitor.js';
import { gameNotesRouter, sessionNotesRouter } from './notes/notes.routes.js';
import { notificationsRouter } from './notifications/notifications.routes.js';
import { notificationPrefsRouter } from './notifications/prefs.routes.js';
import { crawlerPagesRouter } from './seo/crawler-pages.js';
import { ogImageRouter, ogRouter, seoRootRouter } from './seo/seo.routes.js';
import { viewsRouter } from './views/views.routes.js';
import { gameRatingsRouter, myRatingsRouter } from './ratings/ratings.routes.js';
import { adminComplaintsRouter, complaintsRouter } from './moderation/complaints.routes.js';
import { adminSanctionsRouter, mySanctionsRouter } from './moderation/sanctions.routes.js';
import { adminRouter, mySanctionAppealsRouter } from './moderation/admin.routes.js';
import { adminDigestRouter } from './marketing/digest.js';
import { adminTrafficRouter, visitsRouter } from './marketing/traffic.js';
import { timePollsRouter } from './time-polls/time-polls.js';
import { gameRollsRouter } from './dice/game-rolls.js';
import { adminGuestReportsRouter, guestReportsRouter } from './moderation/guest-reports.js';
import { adminLogRouter } from './moderation/log.routes.js';
import {
  adminDeadGamesRouter,
  deadGamesRouter,
  myDeadGamesRouter,
} from './games/dead-games/dead-games.routes.js';
import {
  adminTesterReportsRouter,
  testerReportsRouter,
} from './tester-reports/tester-reports.routes.js';
import {
  adminTextAlertsRouter,
  myTextAlertsRouter,
  textCheckRouter,
} from './text-guard/text-alerts.routes.js';
import type { RealtimeHub } from './realtime/socket.js';
import { healthRouter } from './http/health.js';
import { metricsRouter } from './http/metrics.js';
import { publicConfigRouter } from './http/public-config.js';
import { playerGamesRouter } from './player-games/player-games.routes.js';
import { tourRouter } from './tour/tour.routes.js';
import { savedSearchesRouter } from './saved-searches/saved-searches.routes.js';
import { csrfProtection, rateLimiters } from './http/security.js';
import { requestLogger } from './http/request-log.js';

export type AppDeps = {
  env: Env;
  db: Db;
  redis: Redis;
  /** DI для тестів; за відсутності будуються з env. */
  oauthProviders?: Record<string, OAuthProvider>;
  /** Realtime-хаб; відсутній у тестах без сокетів. */
  realtime?: RealtimeHub;
  /** DI для тестів імпорту iCal: завантаження й розбір (за замовчуванням — безпечні реальні). */
  icsFetcher?: IcsFetcher;
  icsParser?: IcsParser;
  /** DI для тестів обміну іграми (План 93): завантаження стрічки партнера. */
  feedFetcher?: FeedFetcher;
  /** DI для тестів: перевірка посилань на картинки (за замовчуванням — безпечна реальна). */
  imageUrlChecker?: ImageUrlChecker;
  /** DI для тестів: обкладинка гри для фону картки прев'ю (за замовчуванням — безпечна реальна). */
  coverLoader?: CoverLoader;
  /** DI для тестів: мережа й TLS перевірок здоров'я сервісів (План 25). */
  healthProbes?: HealthProbes;
  /** Монітор змін стану сервісів (План 25): тригери позачергових перевірок; відсутній у тестах. */
  healthMonitor?: HealthMonitor;
};

export function createApp(deps: AppDeps): express.Express {
  const { env, redis } = deps;
  const app = express();
  app.set('trust proxy', env.TRUST_PROXY);
  app.disable('x-powered-by');

  const limits = rateLimiters(env, redis);

  // Першим: reqId і лог кожного запиту (метод, шаблон маршруту, статус, тривалість).
  app.use(requestLogger());
  app.use(helmet());
  // Тестовий сервер не індексується: заголовок на всіх відповідях (robots.txt — у seo.routes).
  if (env.DEPLOY_ENV === 'dev') {
    app.use((_req, res, next) => {
      res.setHeader('X-Robots-Tag', 'noindex, nofollow');
      next();
    });
  }
  app.use(cookieParser());
  // Health-check — до rate limiter, CSRF та сесії: без cookie, дешево, не залежить від них.
  app.use(healthRouter(deps, limits.healthAuth));
  // Метрики для збирача Кейна (План 76): так само до лімітів, CSRF і сесії.
  app.use(metricsRouter());
  // Публічні налаштування для фронтенду: без cookie/CSRF/сесії, кеш на хвилину, загальний ліміт.
  app.use(
    // Кожен прапорець окремо: збій одного не вимикає інший.
    publicConfigRouter(env, limits.general, async () => ({
      partners: await hasListedPartners(deps).catch(() => false),
      shopKit: await hasLiveShopKit(deps).catch(() => false),
      clubs: await getLiveTypes(deps)
        .then((t) => t.includes('club'))
        .catch(() => false),
      events: await getLiveTypes(deps)
        .then((t) => t.includes('open_events'))
        .catch(() => false),
      venues: await getLiveTypes(deps)
        .then((t) => t.includes('venue'))
        .catch(() => false),
      poster: await getLiveTypes(deps)
        .then((t) => t.includes('poster'))
        .catch(() => false),
      widgets: await getLiveTypes(deps)
        .then((t) => t.includes('widget'))
        .catch(() => false),
      sponsorBlock: await getLiveTypes(deps)
        .then((t) => t.includes('sponsor'))
        .catch(() => false),
      conventions: await getLiveTypes(deps)
        .then((t) => t.includes('convention'))
        .catch(() => false),
      gameExchange: await getLiveTypes(deps)
        .then((t) => t.includes('game_exchange'))
        .catch(() => false),
    })),
  );
  // Публічний список спонсорів: так само без cookie/CSRF/сесії, кеш на 5 хвилин.
  app.use(publicSponsorsRouter(deps, limits.general));
  app.use(publicPartnersRouter(deps, limits.general));
  app.use(partnerItemGoRouter(deps, limits.general));
  app.use(widgetPublicRouter(deps, limits.general));
  app.use(sponsorBlockRouter(deps, limits.general));
  app.use(exchangePublicRouter(deps, limits.general));
  // Поза /api: без сесії, CSRF-cookie та загального rate limiter (лише GET — тіло не потрібне).
  app.use(seoRootRouter(deps));
  // Картинка прев'ю гри: так само без cookie/CSRF/сесії (кешується), загальний ліміт.
  app.use(ogImageRouter(deps, limits.general));
  // Готові сторінки для пошукових ботів (nginx скеровує їх сюди за user agent).
  app.use('/api/seo', limits.general, crawlerPagesRouter(deps));
  // Публічний ICS-фід: без cookie/CSRF/сесії (секрет — у посиланні), під власними лімітами.
  app.use(calendarFeedPublicRouter(deps, { ip: limits.calFeedIp, token: limits.calFeedToken }));
  // Rate limiter — ДО парсерів тіла: клієнт поза лімітом не змусить розбирати 1 МБ.
  app.use(['/api/auth', '/api/appeals'], limits.auth);
  // Перебір кодів dev-входу на беті: окремий суворий ліміт (лише там маршрут і існує).
  if (devLoginMode(env) === 'beta')
    app.post(`/api/auth${DEV_LOGIN_CODE_PATH}`, limits.devLoginCode);
  // Відгуки: на dev — гості теж, ліміт з IP до сесії; поза dev — лише користувачі (ліміт нижче).
  const devFeedback = env.DEPLOY_ENV === 'dev';
  if (devFeedback) app.post('/api/tester-reports', limits.testerReport);
  app.post('/api/reports', limits.guestReport);
  app.post('/api/visits', limits.visit);
  app.post('/api/time-polls', limits.timePollCreate);
  app.use('/api/time-polls/:token/answers', limits.timePollAnswer);
  app.use('/api', limits.general);
  // Нотатки до 200 000 символів (кирилиця ≈ 400 КБ): окремий ліміт, змонтований ДО глобального
  // (body-parser пропускає вже розібране тіло).
  app.use(['/api/games/:id/notes', '/api/sessions/:id/notes'], express.json({ limit: '1mb' }));
  app.use(express.json({ limit: '100kb' }));
  app.use(csrfProtection(env));
  app.use(loadSession(deps));
  // Кожна перевірка обкладинки, аватара чи логотипа спонсора — зовнішній запит: ≤ 20 на годину на користувача.
  app.post('/api/games', limits.imageCheck);
  app.patch('/api/games/:id', limits.imageCheck);
  app.put('/api/me/avatar', limits.imageCheck);
  app.post('/api/admin/sponsors', limits.imageCheck);
  app.patch('/api/admin/sponsors/:id', limits.imageCheck);
  app.post('/api/admin/partners', limits.imageCheck);
  app.patch('/api/admin/partners/:id', limits.imageCheck);
  if (!devFeedback) app.post('/api/tester-reports', limits.feedback);
  app.post('/api/text-check', limits.textCheck);
  app.get('/api/me/export', limits.dataExport);
  app.post('/api/games/:id/rolls', limits.diceRoll);

  const auth = requireAuth(deps);
  app.use('/api/auth', authRouter(deps));
  app.use('/api/appeals', appealsRouter(deps));
  app.use('/api/me/profile', profileRouter(deps));
  app.use('/api/me/history', profileHistoryRouter(deps));
  app.use('/api/me/availability', availabilityRouter(deps));
  app.use('/api/me/applications', myApplicationsRouter(deps));
  app.use('/api/me/blacklist', blacklistRouter(deps));
  app.use('/api/me/notifications', notificationsRouter(deps));
  app.use('/api/me/notification-prefs', notificationPrefsRouter(deps));
  app.use('/api/me/views', viewsRouter(deps));
  app.use('/api/me/ratings', myRatingsRouter(deps));
  app.use('/api/me/sanctions', mySanctionsRouter(deps));
  app.use('/api/me/sanctions', mySanctionAppealsRouter(deps));
  app.use('/api/me/dead-games', myDeadGamesRouter(deps));
  app.use('/api/me/saved-searches', savedSearchesRouter(deps));
  app.use('/api/me/player-games', playerGamesRouter(deps));
  app.use('/api/me/tour', tourRouter(deps));
  app.use('/api/me/text-alerts', myTextAlertsRouter(deps));
  app.use('/api/me/calendar-import', calendarImportRouter(deps));
  app.use('/api/me/calendar-feed', calendarFeedRouter(deps));
  app.use('/api/me/achievements', myAchievementsRouter(deps));
  app.use('/api/me/chronicle', chronicleRouter(deps));
  app.use('/api/games', playAgainRouter(deps));
  app.use('/api/games', gameInviteRouter(deps));
  app.use('/api/me/looking', lookingRouter(deps));
  app.use('/api/players', playersRouter(deps));
  app.use('/api/me', calendarRouter(deps));
  app.use('/api/me', usersRouter(deps));
  app.use('/api/users', userAchievementsRouter(deps));
  app.use('/api/users', publicUsersRouter(deps));
  app.use('/api/catalog', catalogRouter(deps));
  app.use('/api/games/:id/applications', gameApplicationsRouter(deps));
  app.use('/api/games/:id/notes', gameNotesRouter(deps));
  app.use('/api/games/:id/rolls', gameRollsRouter(deps));
  app.use('/api/sessions/:id/notes', sessionNotesRouter(deps));
  app.use('/api/games/:id/ratings', gameRatingsRouter(deps));
  app.use('/api/games/:id', gameMembersRouter(deps));
  app.use('/api/games/:id', gameSessionsRouter(deps));
  app.use('/api/games/:id', gameSchedulingRouter(deps));
  app.use('/api/games', deadGamesRouter(deps));
  app.use('/api/games', gamesRouter(deps));
  app.use('/api/applications', applicationsRouter(deps));
  app.use('/api/sessions', sessionsRouter(deps));
  app.use('/api/sessions', replacementsRouter(deps));
  app.use('/api/polls', pollsRouter(deps));
  app.use('/api/complaints', complaintsRouter(deps));
  app.use('/api/admin/complaints', adminComplaintsRouter(deps));
  app.use('/api/reports', guestReportsRouter(deps));
  app.use('/api/time-polls', timePollsRouter(deps));
  app.use('/api/visits', visitsRouter(deps));
  app.use('/api/admin/reports', adminGuestReportsRouter(deps));
  app.use('/api/admin/log', adminLogRouter(deps));
  app.use('/api/admin/health', adminHealthRouter(deps));
  app.use('/api/admin/digest', adminDigestRouter(deps));
  app.use('/api/admin/traffic', adminTrafficRouter(deps));
  app.use('/api/admin/text-alerts', adminTextAlertsRouter(deps));
  app.use('/api/text-check', textCheckRouter(deps));
  app.use('/api/admin/dead-games', adminDeadGamesRouter(deps));
  app.use('/api/admin/catalog', adminCatalogRouter(deps));
  app.use('/api/admin/sponsors', adminSponsorsRouter(deps));
  app.use('/api/admin', adminPartnersRouter(deps));
  app.use('/api', shopKitRouter(deps));
  app.use('/api', partnerGamesRouter(deps));
  app.use('/api', clubsRouter(deps));
  app.use('/api', clubEventsRouter(deps));
  app.use('/api', venuesRouter(deps));
  app.use('/api', posterRouter(deps));
  app.use('/api', widgetOwnerRouter(deps));
  app.use('/api', conventionsRouter(deps));
  app.use('/api', partnerCabinetRouter(deps));
  app.use('/api/tester-reports', testerReportsRouter(deps));
  app.use('/api/admin/tester-reports', adminTesterReportsRouter(deps));
  app.use('/api/admin/users', adminAchievementsRouter(deps));
  app.use('/api/admin', adminSanctionsRouter(deps));
  app.use('/api/admin', adminRouter(deps));
  app.use('/api/og', ogRouter(deps));
  app.use('/api/internal', internalRouter(deps));

  // Тестові маршрути — лише в NODE_ENV=test.
  if (env.NODE_ENV === 'test') {
    app.post('/api/health-echo', (req, res) => {
      res.json({ ok: true, body: req.body as unknown });
    });
    app.get('/api/auth/ping', (_req, res) => {
      res.json({ ok: true });
    });
    app.get('/api/test/protected', auth, (req, res) => {
      res.json({ ok: true, userId: req.user!.userId });
    });
    app.get('/api/test/active', auth, requireActive, (_req, res) => {
      res.json({ ok: true });
    });
    app.get('/api/boom/app-error', () => {
      throw new AppError(409, 'NICKNAME_TAKEN');
    });
    app.get('/api/boom/async', async () => {
      await Promise.resolve();
      throw new AppError(409, 'NICKNAME_TAKEN');
    });
    app.get('/api/boom/zod', () => {
      z.object({ a: z.string() }).parse({});
    });
    app.get('/api/boom/unknown', () => {
      throw new Error('secret internals');
    });
  }

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
