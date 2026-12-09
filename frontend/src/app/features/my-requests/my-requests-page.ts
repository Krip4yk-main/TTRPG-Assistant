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
import type {
  MyComplaintDto,
  MyRequestsDto,
  MyRequestsPageDto,
  MyTesterReportDto,
} from '@nri/shared';
import { firstValueFrom } from 'rxjs';
import { AuthStore } from '../../core/auth/auth.store';
import { formatDateTime, viewerTimeZone } from '../../core/i18n/dates';
import { LoadMore, type LoadMoreState } from '../../shared/load-more/load-more';

type Kind = 'complaints' | 'testerReports';

/** Скільки сторінок найбільше дочитати, шукаючи звернення з посилання сповіщення. */
const FIND_PAGES_MAX = 20;

/**
 * «Мої звернення» (План 63, `/my-requests`): свої скарги й відгуки про сайт — що подано, статус і
 * відповідь адміністрації. З посилання сповіщення (`?complaint=ID` / `?report=ID`) — прокрутка
 * до звернення й підсвітка. Апеляції — на «Обмеження акаунта» (тут лише посилання).
 */
@Component({
  selector: 'nri-my-requests-page',
  imports: [MatButtonModule, MatIconModule, RouterLink, TranslatePipe, LoadMore],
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
  /** Стан довантаження кожного виду звернень (План 77). */
  protected readonly moreState = signal<Partial<Record<Kind, LoadMoreState>>>({});

  /** Наступна сторінка скарг чи відгуків; `true` — щось додано. */
  protected async more(kind: Kind): Promise<boolean> {
    const d = this.data();
    const cursor = kind === 'complaints' ? d?.complaintsMore : d?.testerReportsMore;
    if (!d || cursor === undefined || this.moreState()[kind] === 'loading') return false;
    this.moreState.update((m) => ({ ...m, [kind]: 'loading' }));
    const path = kind === 'complaints' ? 'complaints' : 'tester-reports';
    try {
      const page = await firstValueFrom(
        this.http.get<MyRequestsPageDto<MyComplaintDto | MyTesterReportDto>>(
          `/api/me/requests/${path}`,
          { params: { before: cursor } },
        ),
      );
      this.data.update((cur) => {
        if (!cur) return cur;
        const next: MyRequestsDto = { ...cur };
        if (kind === 'complaints') {
          const known = new Set(cur.complaints.map((c) => c.id));
          next.complaints = [
            ...cur.complaints,
            ...(page.items as MyComplaintDto[]).filter((c) => !known.has(c.id)),
          ];
          if (page.nextCursor === null) delete next.complaintsMore;
          else next.complaintsMore = page.nextCursor;
        } else {
          const known = new Set(cur.testerReports.map((r) => r.id));
          next.testerReports = [
            ...cur.testerReports,
            ...(page.items as MyTesterReportDto[]).filter((r) => !known.has(r.id)),
          ];
          if (page.nextCursor === null) delete next.testerReportsMore;
          else next.testerReportsMore = page.nextCursor;
        }
        return next;
      });
      this.moreState.update((m) => ({ ...m, [kind]: 'idle' }));
      return page.items.length > 0;
    } catch {
      this.moreState.update((m) => ({ ...m, [kind]: 'error' }));
      return false;
    }
  }

  constructor() {
    void this.load();
  }

  protected async load(): Promise<void> {
    this.loadFailed.set(false);
    try {
      this.data.set(await firstValueFrom(this.http.get<MyRequestsDto>('/api/me/requests')));
      void this.focusFromLink();
    } catch {
      this.loadFailed.set(true);
    }
  }

  protected when(iso: string): string {
    return formatDateTime(iso, viewerTimeZone(this.auth.me()));
  }

  private async focusFromLink(): Promise<void> {
    const q = this.route.snapshot.queryParamMap;
    const key = q.get('complaint')
      ? `complaint-${q.get('complaint')}`
      : q.get('report')
        ? `report-${q.get('report')}`
        : null;
    if (!key) return;
    // Старе звернення з сповіщення може бути далі першої сторінки — дочитуємо, доки не знайдемо.
    const kind: Kind = key.startsWith('complaint') ? 'complaints' : 'testerReports';
    const id = Number(key.split('-')[1]);
    const has = () =>
      (kind === 'complaints' ? this.data()?.complaints : this.data()?.testerReports)?.some(
        (x) => x.id === id,
      ) ?? false;
    for (let i = 0; i < FIND_PAGES_MAX && !has(); i++) {
      if (!(await this.more(kind))) break;
    }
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
