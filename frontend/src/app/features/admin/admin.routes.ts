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
        title: 'titles.admin',
        loadComponent: () => import('./complaints/complaints').then((m) => m.AdminComplaints),
      },
      {
        path: 'reports',
        title: 'titles.admin',
        loadComponent: () =>
          import('./guest-reports/guest-reports').then((m) => m.AdminGuestReports),
      },
      {
        path: 'users',
        title: 'titles.admin',
        loadComponent: () => import('./users/users').then((m) => m.AdminUsers),
      },
      {
        path: 'users/:publicId',
        title: 'titles.admin',
        loadComponent: () => import('./user-card/user-card').then((m) => m.AdminUserCard),
      },
      {
        path: 'appeals',
        title: 'titles.admin',
        loadComponent: () => import('./appeals/appeals').then((m) => m.AdminAppeals),
      },
      {
        path: 'ratings',
        title: 'titles.admin',
        loadComponent: () => import('./ratings/ratings').then((m) => m.AdminRatings),
      },
      {
        path: 'texts',
        title: 'titles.admin',
        loadComponent: () => import('./texts/texts').then((m) => m.AdminTexts),
      },
      {
        path: 'dead-games',
        title: 'titles.admin',
        loadComponent: () => import('./dead-games/dead-games').then((m) => m.AdminDeadGames),
      },
      {
        path: 'roles',
        title: 'titles.admin',
        canActivate: [staffGuard('admin')],
        loadComponent: () => import('./roles/roles').then((m) => m.AdminRoles),
      },
      {
        path: 'catalog',
        title: 'titles.admin',
        canActivate: [staffGuard('admin')],
        loadComponent: () => import('./catalog/catalog').then((m) => m.AdminCatalog),
      },
      {
        path: 'log',
        title: 'titles.admin',
        canActivate: [staffGuard('admin')],
        loadComponent: () => import('./log/log').then((m) => m.AdminLog),
      },
      {
        path: 'sponsors',
        title: 'titles.admin',
        canActivate: [staffGuard('admin')],
        loadComponent: () => import('./sponsors/sponsors').then((m) => m.AdminSponsors),
      },
      {
        path: 'tester-reports',
        title: 'titles.admin',
        canActivate: [staffGuard('admin')],
        loadComponent: () =>
          import('./tester-reports/tester-reports').then((m) => m.AdminTesterReports),
      },
    ],
  },
];
