import type { Routes } from '@angular/router';
import { staffGuard } from './admin.guards';
import { AdminShell } from './admin-shell/admin-shell';

/**
 * Розділ `/admin` (окремий чанк). Вкладки «Скарги», «Користувачі», «Апеляції», «Відгуки»,
 * «Тексти», «Мертві ігри» — модератору й вище; «Ролі», «Каталог» і «Журнал» — адміну й власнику.
 * «Відгуки про сайт» (звіти тестерів і відгуки користувачів) — адміну й власнику, у всіх середовищах.
 * «Спонсори» (список на `/sponsors/list`) — адміну й власнику.
 */
export const ADMIN_ROUTES: Routes = [
  {
    path: '',
    component: AdminShell,
    canActivate: [staffGuard('moderator')],
    children: [
      { path: '', pathMatch: 'full', redirectTo: 'complaints' },
      {
        path: 'complaints',
        title: 'titles.adminTabs.complaints',
        loadComponent: () => import('./complaints/complaints').then((m) => m.AdminComplaints),
      },
      {
        path: 'reports',
        title: 'titles.adminTabs.reports',
        loadComponent: () =>
          import('./guest-reports/guest-reports').then((m) => m.AdminGuestReports),
      },
      {
        path: 'users',
        title: 'titles.adminTabs.users',
        loadComponent: () => import('./users/users').then((m) => m.AdminUsers),
      },
      {
        path: 'users/:publicId',
        title: 'titles.adminTabs.users',
        loadComponent: () => import('./user-card/user-card').then((m) => m.AdminUserCard),
      },
      {
        path: 'appeals',
        title: 'titles.adminTabs.appeals',
        loadComponent: () => import('./appeals/appeals').then((m) => m.AdminAppeals),
      },
      {
        path: 'ratings',
        title: 'titles.adminTabs.ratings',
        loadComponent: () => import('./ratings/ratings').then((m) => m.AdminRatings),
      },
      {
        path: 'texts',
        title: 'titles.adminTabs.texts',
        loadComponent: () => import('./texts/texts').then((m) => m.AdminTexts),
      },
      {
        path: 'dead-games',
        title: 'titles.adminTabs.deadGames',
        loadComponent: () => import('./dead-games/dead-games').then((m) => m.AdminDeadGames),
      },
      {
        path: 'roles',
        title: 'titles.adminTabs.roles',
        canActivate: [staffGuard('admin')],
        loadComponent: () => import('./roles/roles').then((m) => m.AdminRoles),
      },
      {
        path: 'catalog',
        title: 'titles.adminTabs.catalog',
        canActivate: [staffGuard('admin')],
        loadComponent: () => import('./catalog/catalog').then((m) => m.AdminCatalog),
      },
      {
        path: 'log',
        title: 'titles.adminTabs.log',
        canActivate: [staffGuard('admin')],
        loadComponent: () => import('./log/log').then((m) => m.AdminLog),
      },
      {
        path: 'health',
        title: 'titles.adminTabs.health',
        canActivate: [staffGuard('admin')],
        loadComponent: () => import('./health/health').then((m) => m.AdminHealth),
      },
      {
        path: 'sponsors',
        title: 'titles.adminTabs.sponsors',
        canActivate: [staffGuard('admin')],
        loadComponent: () => import('./sponsors/sponsors').then((m) => m.AdminSponsors),
      },
      {
        path: 'partners',
        title: 'titles.adminTabs.partners',
        canActivate: [staffGuard('admin')],
        loadComponent: () => import('./partners/partners').then((m) => m.AdminPartners),
      },
      {
        path: 'digest',
        title: 'titles.adminTabs.digest',
        canActivate: [staffGuard('admin')],
        loadComponent: () => import('./digest/digest').then((m) => m.AdminDigest),
      },
      {
        path: 'traffic',
        title: 'titles.adminTabs.traffic',
        canActivate: [staffGuard('admin')],
        loadComponent: () => import('./traffic/traffic').then((m) => m.AdminTraffic),
      },
      {
        path: 'tester-reports',
        title: 'titles.adminTabs.testerReports',
        canActivate: [staffGuard('admin')],
        loadComponent: () =>
          import('./tester-reports/tester-reports').then((m) => m.AdminTesterReports),
      },
    ],
  },
];
