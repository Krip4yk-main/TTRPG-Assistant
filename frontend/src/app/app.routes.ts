import { inject } from '@angular/core';
import type { Routes } from '@angular/router';
import { devLoginRoutes } from '../environments/runtime-config';
import { activeGuard, guestGuard, notPendingGuard, pendingGuard } from './core/auth/auth.guards';
import { publicConfigGuard } from './core/config/public-config.guard';
import { SUPPORT_PAGE_URL } from './core/support/support';
import { NEWCOMER_CHAPTERS } from './features/newcomers/newcomers-chapters';
import type { RouteSeo } from './core/seo/seo.service';
import { bothViewsPage, gmPage, playerPage } from './core/view-mode/view-mode-routing';

/**
 * Сторінки виду (`gmPage` / `playerPage`): у «Виді гравця» не видно сторінок майстра, і навпаки;
 * перехід на сторінку іншого виду перемикає вид (`ViewModeRouting`). Решта — спільні.
 */
export const routes: Routes = [
  {
    path: '',
    pathMatch: 'full',
    canActivate: [notPendingGuard],
    data: bothViewsPage(),
    title: 'titles.home',
    // Вид майстра — «Мої ігри», вид гравця (і гість) — пошук ігор.
    loadComponent: () => import('./features/home/home-page/home-page').then((m) => m.HomePage),
  },
  {
    // Пошук ігор окремою адресою: гість на головній бачить головну для гостей.
    path: 'games',
    pathMatch: 'full',
    canActivate: [notPendingGuard],
    title: 'titles.games',
    loadComponent: () =>
      import('./features/search/search-page/search-page').then((m) => m.SearchPage),
  },
  {
    path: 'login',
    canActivate: [guestGuard, publicConfigGuard],
    title: 'titles.login',
    loadComponent: () => import('./features/auth/login/login').then((m) => m.Login),
  },
  // Прихований dev-вхід бети (генерується лише для beta; поза нею порожньо).
  ...devLoginRoutes,
  {
    path: 'complete-profile',
    canActivate: [pendingGuard],
    title: 'titles.completeProfile',
    loadComponent: () =>
      import('./features/auth/complete-profile/complete-profile').then((m) => m.CompleteProfile),
  },
  {
    path: 'account',
    // Кнопки прив'язки провайдерів залежать від /api/public-config.
    canActivate: [activeGuard, publicConfigGuard],
    title: 'titles.account',
    loadComponent: () =>
      import('./features/account/account-settings/account-settings').then((m) => m.AccountSettings),
  },
  {
    // Вхід у видалений акаунт: без сесії, за одноразовим дозволом у куці (без guard-ів — і гість,
    // і людина з іншим акаунтом у цьому браузері бачать те саме).
    path: 'account/restore',
    title: 'titles.accountRestore',
    data: { noindex: true },
    loadComponent: () =>
      import('./features/auth/account-restore/account-restore').then((m) => m.AccountRestore),
  },
  {
    path: 'settings/notifications',
    canActivate: [activeGuard],
    title: 'titles.notificationSettings',
    loadComponent: () =>
      import('./features/notifications/notification-settings/notification-settings').then(
        (m) => m.NotificationSettings,
      ),
  },
  {
    path: 'my-games',
    canActivate: [activeGuard],
    // Вид майстра — його ігри, вид гравця — ігри, де він учасник.
    data: bothViewsPage(),
    title: 'titles.myGames',
    loadComponent: () =>
      import('./features/games/my-games-page/my-games-page').then((m) => m.MyGamesPage),
  },
  {
    path: 'my-applications',
    canActivate: [activeGuard],
    data: playerPage('/my-games'),
    title: 'titles.myApplications',
    loadComponent: () =>
      import('./features/applications/my-applications/my-applications').then(
        (m) => m.MyApplications,
      ),
  },
  {
    path: 'looking',
    canActivate: [activeGuard],
    data: playerPage('/my-games'),
    title: 'titles.looking',
    loadComponent: () =>
      import('./features/player-requests/looking-page/looking-page').then((m) => m.LookingPage),
  },
  {
    path: 'players',
    canActivate: [activeGuard],
    data: gmPage('/my-games'),
    title: 'titles.players',
    loadComponent: () =>
      import('./features/player-requests/players-page/players-page').then((m) => m.PlayersPage),
  },
  {
    path: 'games/new',
    canActivate: [activeGuard],
    data: gmPage(),
    title: 'titles.newGame',
    loadComponent: () => import('./features/games/game-form/game-form').then((m) => m.GameForm),
  },
  {
    path: 'games/:id/edit',
    canActivate: [activeGuard],
    data: gmPage(),
    title: 'titles.editGame',
    loadComponent: () => import('./features/games/game-form/game-form').then((m) => m.GameForm),
  },
  {
    path: 'games/:id/applications',
    canActivate: [activeGuard],
    data: gmPage(),
    title: 'titles.gameApplications',
    loadComponent: () =>
      import('./features/applications/game-applications/game-applications').then(
        (m) => m.GameApplications,
      ),
  },
  {
    path: 'games/:id/rate',
    canActivate: [activeGuard],
    title: 'titles.rate',
    loadComponent: () => import('./features/ratings/rate-page/rate-page').then((m) => m.RatePage),
  },
  {
    path: 'ratings',
    canActivate: [activeGuard],
    title: 'titles.ratings',
    loadComponent: () =>
      import('./features/ratings/pending-ratings/pending-ratings').then((m) => m.PendingRatings),
  },
  {
    path: 'blacklist',
    canActivate: [activeGuard],
    title: 'titles.blacklist',
    loadComponent: () =>
      import('./features/members/blacklist-page/blacklist-page').then((m) => m.BlacklistPage),
  },
  {
    path: 'my-sanctions',
    canActivate: [activeGuard],
    title: 'titles.mySanctions',
    loadComponent: () =>
      import('./features/moderation/my-sanctions/my-sanctions').then((m) => m.MySanctions),
  },
  // Добірки ігор для пошуковиків (план кампанії, п. 18): до `games/:id`, бо шлях збігається з ним.
  ...(['online', 'newcomers', 'oneshots'] as const).map((landing) => ({
    path: `games/${landing}`,
    title: 'titles.games',
    data: { landing },
    loadComponent: () =>
      import('./features/landing/games-landing/games-landing').then((m) => m.GamesLanding),
  })),
  ...(['system', 'city'] as const).map((landing) => ({
    path: `games/${landing}/:slug`,
    title: 'titles.games',
    data: { landing },
    loadComponent: () =>
      import('./features/landing/games-landing/games-landing').then((m) => m.GamesLanding),
  })),
  {
    path: 'games/:id',
    title: 'titles.game',
    loadComponent: () =>
      import('./features/games/game-details/game-details').then((m) => m.GameDetails),
  },
  {
    path: 'users/:publicId',
    title: 'titles.profile',
    loadComponent: () =>
      import('./features/profile/profile-page/profile-page').then((m) => m.ProfilePage),
  },
  {
    path: 'users/:publicId/achievements',
    title: 'titles.achievements',
    loadComponent: () =>
      import('./features/achievements/user-achievements/user-achievements').then(
        (m) => m.UserAchievements,
      ),
  },
  {
    path: 'achievements',
    canActivate: [activeGuard],
    title: 'titles.achievements',
    loadComponent: () =>
      import('./features/achievements/my-achievements/my-achievements').then(
        (m) => m.MyAchievements,
      ),
  },
  {
    path: 'chronicle',
    canActivate: [activeGuard],
    title: 'titles.chronicle',
    loadComponent: () =>
      import('./features/chronicle/chronicle-page/chronicle-page').then((m) => m.ChroniclePage),
  },
  {
    // Клуби (План 84): власник клубу керує майстрами, майстер відповідає на запрошення.
    path: 'my-clubs',
    canActivate: [activeGuard],
    title: 'titles.myClubs',
    loadComponent: () => import('./features/clubs/my-clubs').then((m) => m.MyClubs),
  },
  {
    // Кабінет партнера (План 92): поруч із «Моїми клубами», не замість.
    path: 'partner-cabinet',
    canActivate: [activeGuard],
    title: 'titles.partnerCabinet',
    loadComponent: () =>
      import('./features/partner-cabinet/partner-cabinet').then((m) => m.PartnerCabinet),
  },
  {
    // Заклад для власника (План 86): дані й запити столів.
    path: 'my-clubs/:id/venue',
    canActivate: [activeGuard],
    title: 'titles.clubVenue',
    loadComponent: () => import('./features/clubs/venue/club-venue').then((m) => m.ClubVenue),
  },
  {
    // Ігротеки клубу для власника (План 85).
    path: 'my-clubs/:id/events',
    canActivate: [activeGuard],
    title: 'titles.clubEvents',
    loadComponent: () =>
      import('./features/clubs/club-events/club-events').then((m) => m.ClubEvents),
  },
  {
    // Афіша партнера для власника (План 88).
    path: 'my-clubs/:id/poster',
    canActivate: [activeGuard],
    title: 'titles.clubPoster',
    loadComponent: () => import('./features/clubs/poster/club-poster').then((m) => m.ClubPoster),
  },
  {
    // Віджет розкладу партнера для власника (План 89).
    path: 'my-clubs/:id/widget',
    canActivate: [activeGuard],
    title: 'titles.clubWidget',
    loadComponent: () => import('./features/clubs/widget/club-widget').then((m) => m.ClubWidget),
  },
  {
    // Конвенти партнера для організатора (План 91).
    path: 'my-clubs/:id/conventions',
    canActivate: [activeGuard],
    title: 'titles.conventions',
    loadComponent: () =>
      import('./features/conventions/mine/my-conventions').then((m) => m.MyConventions),
  },
  {
    path: 'my-clubs/:id/conventions/:cid',
    canActivate: [activeGuard],
    title: 'titles.conventions',
    loadComponent: () =>
      import('./features/conventions/manage/convention-manage').then((m) => m.ConventionManage),
  },
  {
    path: 'my-clubs/:id/conventions/:cid/sheets',
    canActivate: [activeGuard],
    title: 'titles.conventionSheets',
    loadComponent: () =>
      import('./features/conventions/sheets/convention-sheets').then((m) => m.ConventionSheets),
  },
  {
    path: 'my-requests',
    canActivate: [activeGuard],
    title: 'titles.myRequests',
    loadComponent: () =>
      import('./features/my-requests/my-requests-page').then((m) => m.MyRequestsPage),
  },
  {
    path: 'profile/edit',
    canActivate: [activeGuard],
    title: 'titles.profileEdit',
    loadComponent: () =>
      import('./features/profile/profile-edit/profile-edit').then((m) => m.ProfileEdit),
  },
  {
    path: 'calendar',
    canActivate: [activeGuard],
    title: 'titles.calendar',
    loadComponent: () =>
      import('./features/calendar/calendar-page/calendar-page').then((m) => m.CalendarPage),
  },
  {
    // Розділ персоналу — окремий чанк; доступ за роллю перевіряє guard усередині.
    path: 'admin',
    loadChildren: () => import('./features/admin/admin.routes').then((m) => m.ADMIN_ROUTES),
  },
  {
    path: 'about',
    title: 'titles.about',
    loadComponent: () => import('./features/about/about').then((m) => m.About),
  },
  {
    // Оновлення сайту від 1.0 (тексти — `updates.uk.ts`, запис на кожну нову версію).
    path: 'updates',
    title: 'titles.updates',
    data: { seo: { descriptionKey: 'updates.lead' } satisfies RouteSeo },
    loadComponent: () => import('./features/updates/updates').then((m) => m.Updates),
  },
  {
    path: 'support',
    title: 'titles.support',
    // Доки немає сторінки «Бази» (`SUPPORT_URL` = null), маршрут не існує — «Сторінку не знайдено».
    canMatch: [() => !!inject(SUPPORT_PAGE_URL)],
    loadComponent: () => import('./features/support/support').then((m) => m.Support),
  },
  // «Новачку» (План 73): вкладки розділів; «Перша гра» — один із них, стара адреса веде туди.
  { path: 'first-game', pathMatch: 'full', redirectTo: 'newcomers/first-game' },
  {
    path: 'newcomers',
    loadComponent: () =>
      import('./features/newcomers/newcomers-shell/newcomers-shell').then((m) => m.NewcomersShell),
    children: [
      {
        path: '',
        pathMatch: 'full',
        title: 'titles.newcomers',
        data: { seo: { descriptionKey: 'newcomers.guide.overview.lead' } satisfies RouteSeo },
        loadComponent: () =>
          import('./features/newcomers/newcomers-overview/newcomers-overview').then(
            (m) => m.NewcomersOverview,
          ),
      },
      ...(['whatIs', 'afterBg3', 'onSite'] as const).map((chapter) => ({
        path: NEWCOMER_CHAPTERS.find((c) => c.key === chapter)!.path,
        // «Після Baldur's Gate 3» шукають у Google — у заголовку вкладки повна назва статті.
        title:
          chapter === 'afterBg3'
            ? 'newcomers.guide.afterBg3.title'
            : `newcomers.guide.chapters.${chapter}`,
        data: {
          chapter,
          seo: { descriptionKey: `newcomers.guide.${chapter}.lead` } satisfies RouteSeo,
        },
        loadComponent: () =>
          import('./features/newcomers/newcomers-chapter/newcomers-chapter').then(
            (m) => m.NewcomersChapter,
          ),
      })),
      {
        path: 'first-game',
        title: 'titles.firstGame',
        data: { seo: { descriptionKey: 'firstGame.lead' } satisfies RouteSeo },
        loadComponent: () => import('./features/first-game/first-game').then((m) => m.FirstGame),
      },
      {
        path: 'faq',
        title: 'newcomers.guide.chapters.faq',
        data: { seo: { descriptionKey: 'newcomers.guide.faq.lead' } satisfies RouteSeo },
        loadComponent: () =>
          import('./features/newcomers/newcomers-faq/newcomers-faq').then((m) => m.NewcomersFaq),
      },
    ],
  },
  {
    path: 'systems',
    title: 'titles.systems',
    loadComponent: () => import('./features/systems/systems-page').then((m) => m.SystemsPage),
  },
  {
    path: 'time',
    title: 'titles.timePoll',
    loadComponent: () =>
      import('./features/time-poll/time-poll-create').then((m) => m.TimePollCreate),
  },
  {
    path: 'time/:token',
    title: 'titles.timePoll',
    data: { noindex: true },
    loadComponent: () => import('./features/time-poll/time-poll-page').then((m) => m.TimePollPage),
  },
  {
    path: 'report',
    title: 'titles.report',
    loadComponent: () => import('./features/report/report-page').then((m) => m.ReportPage),
  },
  {
    path: 'privacy',
    title: 'titles.privacy',
    data: { doc: 'privacy' },
    loadComponent: () => import('./features/legal/legal-page/legal-page').then((m) => m.LegalPage),
  },
  {
    path: 'terms',
    title: 'titles.terms',
    data: { doc: 'terms' },
    loadComponent: () => import('./features/legal/legal-page/legal-page').then((m) => m.LegalPage),
  },
  {
    // Сторінка для спонсорів: промо-картинка вантажиться лише тут (окремий лінивий чанк).
    path: 'sponsors',
    title: 'titles.sponsors',
    data: {
      seo: {
        descriptionKey: 'sponsors.seo.description',
        image: 'assets/promo/nri-promo-og.jpg',
      } satisfies RouteSeo,
    },
    loadComponent: () => import('./features/sponsors/sponsors').then((m) => m.Sponsors),
  },
  {
    // Публічний список спонсорів (лише опубліковані; керування — в адмінці, вкладка «Спонсори»).
    path: 'sponsors/list',
    title: 'titles.sponsorsList',
    data: {
      seo: {
        descriptionKey: 'sponsorsList.seo.description',
        image: 'assets/promo/nri-promo-og.jpg',
      } satisfies RouteSeo,
    },
    loadComponent: () =>
      import('./features/sponsors/sponsors-list/sponsors-list').then((m) => m.SponsorsList),
  },
  {
    // Ігротеки (План 85): немає жодної — «не знайдено».
    path: 'events',
    title: 'titles.events',
    loadComponent: () => import('./features/events/events-page').then((m) => m.EventsPage),
  },
  {
    // Сторінка конвенту (План 91): не діє співпраця — «не знайдено».
    path: 'conventions/:id',
    title: 'titles.conventions',
    loadComponent: () =>
      import('./features/conventions/page/convention-page').then((m) => m.ConventionPage),
  },
  {
    // Афіша (План 88): події партнерів і ігротеки; порожньо — «не знайдено».
    path: 'poster',
    title: 'titles.poster',
    loadComponent: () => import('./features/poster/poster-page').then((m) => m.PosterPage),
  },
  {
    path: 'events/:id/:date',
    title: 'titles.events',
    loadComponent: () => import('./features/events/event-day').then((m) => m.EventDay),
  },
  {
    // Партнери (План 82): поки немає живої співпраці — сторінка показує «не знайдено».
    path: 'partners',
    title: 'titles.partners',
    data: {
      seo: {
        descriptionKey: 'partners.seo.description',
        image: 'assets/promo/nri-promo-og.jpg',
      } satisfies RouteSeo,
    },
    loadComponent: () => import('./features/partners/partners').then((m) => m.Partners),
  },
  {
    // Неіснуюча адреса — сторінка 404 (адреса в рядку браузера лишається).
    path: '**',
    title: 'titles.notFound',
    data: { noindex: true },
    loadComponent: () => import('./features/not-found/not-found').then((m) => m.NotFound),
  },
];
