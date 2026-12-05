import { HttpClient } from '@angular/common/http';
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  afterNextRender,
  inject,
  Injector,
  signal,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { TranslatePipe } from '@ngx-translate/core';
import type { MyRequestsDto } from '@nri/shared';
import { firstValueFrom } from 'rxjs';
import { AuthStore } from '../../core/auth/auth.store';
import { formatDateTime, viewerTimeZone } from '../../core/i18n/dates';

/**
 * «Мої звернення» (План 63, `/my-requests`): свої скарги й відгуки про сайт — що подано, статус і
 * відповідь адміністрації. З посилання сповіщення (`?complaint=ID` / `?report=ID`) — прокрутка
 * до звернення й підсвітка. Апеляції — на «Обмеження акаунта» (тут лише посилання).
 */
@Component({
  selector: 'nri-my-requests-page',
  imports: [MatButtonModule, MatIconModule, RouterLink, TranslatePipe],
  templateUrl: './my-requests-page.html',
  styleUrl: './my-requests-page.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MyRequestsPage {
  private readonly http = inject(HttpClient);
  private readonly auth = inject(AuthStore);
  private readonly route = inject(ActivatedRoute);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);

  protected readonly data = signal<MyRequestsDto | null>(null);
  protected readonly loadFailed = signal(false);
  /** Звернення з посилання сповіщення — підсвічене (`complaint-7`, `report-3`). */
  protected readonly focused = signal<string | null>(null);

  constructor() {
    void this.load();
  }

  protected async load(): Promise<void> {
    this.loadFailed.set(false);
    try {
      this.data.set(await firstValueFrom(this.http.get<MyRequestsDto>('/api/me/requests')));
      this.focusFromLink();
    } catch {
      this.loadFailed.set(true);
    }
  }

  protected when(iso: string): string {
    return formatDateTime(iso, viewerTimeZone(this.auth.me()));
  }

  private focusFromLink(): void {
    const q = this.route.snapshot.queryParamMap;
    const key = q.get('complaint')
      ? `complaint-${q.get('complaint')}`
      : q.get('report')
        ? `report-${q.get('report')}`
        : null;
    if (!key) return;
    this.focused.set(key);
    afterNextRender(
      () => {
        const el = this.host.nativeElement.querySelector<HTMLElement>(`#${key}`);
        el?.scrollIntoView?.({ block: 'center' });
        el?.focus({ preventScroll: true });
      },
      { injector: this.injector },
    );
  }
}
