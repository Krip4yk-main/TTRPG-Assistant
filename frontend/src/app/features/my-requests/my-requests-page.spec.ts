import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { provideTranslateService } from '@ngx-translate/core';
import type { MyRequestsDto } from '@nri/shared';
import { AuthStore } from '../../core/auth/auth.store';
import { MyRequestsPage } from './my-requests-page';

const data: MyRequestsDto = {
  complaints: [
    {
      id: 7,
      reason: 'harassment',
      message: 'Образи в чаті',
      status: 'dismissed',
      targetUser: { publicId: 'abcdefghjk', nickname: 'Ярема' },
      targetGame: null,
      reply: 'Перевірили листування — порушень не знайшли.',
      repliedAt: '2026-12-05T10:00:00.000Z',
      resolvedAt: '2026-12-05T10:00:00.000Z',
      createdAt: '2026-12-04T10:00:00.000Z',
    },
    {
      id: 8,
      reason: 'scam',
      message: '',
      status: 'new',
      targetUser: null,
      targetGame: { id: 3, title: null },
      reply: null,
      repliedAt: null,
      resolvedAt: null,
      createdAt: '2026-12-03T10:00:00.000Z',
    },
  ],
  testerReports: [
    {
      id: 3,
      kind: 'idea',
      text: 'Темна тема календаря',
      pageUrl: 'https://nri.example/calendar',
      status: 'processed',
      reply: 'Додали в план.',
      repliedAt: '2026-12-05T11:00:00.000Z',
      processedAt: '2026-12-05T11:00:00.000Z',
      createdAt: '2026-12-02T10:00:00.000Z',
    },
  ],
  appealsCount: 1,
  complaintsTotal: 2,
  testerReportsTotal: 1,
};

describe('MyRequestsPage («Мої звернення»)', () => {
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        // Без перевірки входу маршруту: сторінку відкриває вже увійдений.
        provideRouter([{ path: 'my-requests', component: MyRequestsPage }]),
        provideTranslateService(),
      ],
    });
    http = TestBed.inject(HttpTestingController);
  });
  afterEach(() => {
    // Фонова перевірка сесії (`/api/me`) тут не цікава.
    http.match('/api/me');
    http.verify();
  });

  async function open(url: string) {
    TestBed.inject(AuthStore).setMe({
      id: 1,
      publicId: 'me00000001',
      nickname: 'Я',
      status: 'active',
      role: 'user',
      timezone: 'Europe/Kyiv',
    } as never);
    const harness = await RouterTestingHarness.create();
    const page = await harness.navigateByUrl(url, MyRequestsPage);
    http.expectOne('/api/me/requests').flush(data);
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(harness.routeNativeElement!.querySelector('[role="status"]')).toBeNull();
    });
    return { page, el: harness.routeNativeElement! };
  }

  it('lists own complaints and reports with statuses and the administration replies', async () => {
    const { el } = await open('/my-requests');
    const c7 = el.querySelector<HTMLElement>('[data-complaint="7"]')!;
    expect(c7.textContent).toContain('moderation.reasons.harassment');
    expect(c7.textContent).toContain('myRequests.complaintStatus.dismissed');
    expect(c7.querySelector('a[href="/users/abcdefghjk"]')!.textContent).toContain('Ярема');
    expect(c7.querySelector('.reply-text')!.textContent).toContain('порушень не знайшли');
    const c8 = el.querySelector<HTMLElement>('[data-complaint="8"]')!;
    expect(c8.textContent).toContain('myRequests.gameGone');
    expect(c8.textContent).toContain('myRequests.waiting');
    expect(c8.querySelector('.reply')).toBeNull();
    const r3 = el.querySelector<HTMLElement>('[data-report="3"]')!;
    expect(r3.textContent).toContain('testerReport.kinds.idea');
    expect(r3.querySelector('.reply-text')!.textContent).toContain('Додали в план.');
    expect(el.querySelector('a[href="/my-sanctions"]')).not.toBeNull();
  });

  it('a link from a notification highlights that request', async () => {
    const { el } = await open('/my-requests?complaint=7');
    expect(el.querySelector('[data-complaint="7"]')!.classList).toContain('focused');
    expect(el.querySelector('[data-complaint="8"]')!.classList).not.toContain('focused');
  });
});

describe('MyRequestsPage — long lists', () => {
  let http: HttpTestingController;
  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([{ path: 'my-requests', component: MyRequestsPage }]),
        provideTranslateService(),
      ],
    });
    http = TestBed.inject(HttpTestingController);
  });
  afterEach(() => {
    http.match('/api/me');
    http.verify();
  });

  it('an old request from a notification: more pages are read until it is found', async () => {
    TestBed.inject(AuthStore).setMe({ id: 1, timezone: 'Europe/Kyiv' } as never);
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl('/my-requests?complaint=3', MyRequestsPage);
    http.expectOne('/api/me/requests').flush({ ...data, complaintsMore: 7, complaintsTotal: 3 });
    const req = await vi.waitFor(() =>
      http.expectOne((r) => r.url === '/api/me/requests/complaints'),
    );
    expect(req.request.params.get('before')).toBe('7');
    req.flush({ items: [{ ...data.complaints[0]!, id: 3 }], nextCursor: null });
    await vi.waitFor(() => {
      harness.detectChanges();
      const el = harness.routeNativeElement!;
      expect(el.querySelector('[data-complaint="3"]')!.classList).toContain('focused');
      expect(el.querySelector('nri-load-more')).toBeNull();
    });
  });
});

describe('the /my-requests route', () => {
  it('is lazy and only for signed-in active users', async () => {
    const { routes } = await import('../../app.routes');
    const r = routes.find((x) => x.path === 'my-requests')!;
    expect(r.loadComponent).toBeDefined();
    expect(r.canActivate?.length).toBe(1);
    expect(r.title).toBe('titles.myRequests');
  });
});
