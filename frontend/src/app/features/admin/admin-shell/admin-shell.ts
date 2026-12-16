import { HttpClient } from '@angular/common/http';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  signal,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { filter, firstValueFrom } from 'rxjs';
import { MatTabsModule } from '@angular/material/tabs';
import { TranslatePipe } from '@ngx-translate/core';
import type { UserRole } from '@nri/shared';
import { AuthStore } from '../../../core/auth/auth.store';
import { roleAtLeast } from '../../../core/auth/roles';
import { StaffTerms } from '../staff-terms/staff-terms';

/** Лічильники черг (`GET /api/admin/counts`). */
export interface AdminCounts {
  complaints: number;
  appeals: number;
  texts: number;
}

interface AdminTab {
  path: string;
  label: string;
  min: UserRole;
  /** Скільки нового чекає в черзі вкладки (з `AdminCounts`). */
  count?: keyof AdminCounts;
}

const TABS: readonly AdminTab[] = [
  { path: 'complaints', label: 'admin.tabs.complaints', min: 'moderator', count: 'complaints' },
  { path: 'reports', label: 'admin.tabs.reports', min: 'moderator' },
  { path: 'users', label: 'admin.tabs.users', min: 'moderator' },
  { path: 'appeals', label: 'admin.tabs.appeals', min: 'moderator', count: 'appeals' },
  { path: 'ratings', label: 'admin.tabs.ratings', min: 'moderator' },
  { path: 'texts', label: 'admin.tabs.texts', min: 'moderator', count: 'texts' },
  { path: 'dead-games', label: 'admin.tabs.deadGames', min: 'moderator' },
  { path: 'roles', label: 'admin.tabs.roles', min: 'admin' },
  { path: 'catalog', label: 'admin.tabs.catalog', min: 'admin' },
  { path: 'sponsors', label: 'admin.tabs.sponsors', min: 'admin' },
  { path: 'partners', label: 'admin.tabs.partners', min: 'admin' },
  { path: 'digest', label: 'admin.tabs.digest', min: 'admin' },
  { path: 'traffic', label: 'admin.tabs.traffic', min: 'admin' },
  { path: 'log', label: 'admin.tabs.log', min: 'admin' },
  { path: 'health', label: 'admin.tabs.health', min: 'admin' },
  { path: 'tester-reports', label: 'admin.tabs.testerReports', min: 'admin' },
];

/**
 * Каркас розділу «Адмінка»: заголовок і вкладки за роллю (навігація маршрутами). На вкладках черг
 * — скільки нового чекає (скарги, апеляції, тексти); оновлюється з кожним переходом у розділі.
 */
@Component({
  selector: 'nri-admin-shell',
  imports: [RouterLink, RouterLinkActive, RouterOutlet, MatTabsModule, StaffTerms, TranslatePipe],
  templateUrl: './admin-shell.html',
  styleUrl: './admin-shell.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AdminShell {
  private readonly auth = inject(AuthStore);
  /** Спершу — нерозголошення. */
  protected readonly pending = computed(() => this.auth.me()?.staffPending === true);
  protected readonly tabs = computed(() => {
    const role = this.auth.me()?.role;
    return TABS.filter((t) => roleAtLeast(role, t.min));
  });
  protected readonly counts = signal<AdminCounts | null>(null);
  private readonly http = inject(HttpClient);
  private readonly nav = toSignal(
    inject(Router).events.pipe(filter((e) => e instanceof NavigationEnd)),
  );

  constructor() {
    effect(() => {
      this.nav();
      if (!this.pending()) void this.loadCounts();
    });
  }

  /** Число для вкладки: лише коли щось чекає. */
  protected countOf(tab: AdminTab): number | null {
    const n = tab.count ? (this.counts()?.[tab.count] ?? 0) : 0;
    return n > 0 ? n : null;
  }

  private async loadCounts(): Promise<void> {
    try {
      this.counts.set(await firstValueFrom(this.http.get<AdminCounts>('/api/admin/counts')));
    } catch {
      // Лічильники — підказка: без них вкладки працюють як були.
    }
  }
}
