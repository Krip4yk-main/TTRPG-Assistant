import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { provideTranslateService } from '@ngx-translate/core';
import type { AdminPartnerFeedDto } from '@nri/shared';
import { AuthStore } from '../../../../core/auth/auth.store';
import { AdminPartnerFeed } from './partner-feed';

const KEY = 'ab'.repeat(16);
const FEED: AdminPartnerFeedDto = {
  live: true,
  importUrl: 'https://partner.example/feed.json',
  importEnabled: true,
  exportEnabled: true,
  exportKey: KEY,
  lastPullAt: '2026-12-16T10:00:00.000Z',
  lastError: 'timeout',
  games: [
    {
      id: 3,
      title: 'Чужа гра',
      url: 'https://partner.example/g/3',
      startsAt: null,
      textBlocked: true,
      hidden: false,
      ageSkipped: false,
    },
  ],
  stats: { clicks: 4, pulls: 9 },
};

describe('AdminPartnerFeed', () => {
  let http: HttpTestingController;

  async function create(feed: AdminPartnerFeedDto = FEED) {
    TestBed.configureTestingModule({
      imports: [AdminPartnerFeed],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideTranslateService(),
        { provide: AuthStore, useValue: { me: signal({ timezone: 'Europe/Kyiv' }) } },
      ],
    });
    http = TestBed.inject(HttpTestingController);
    const fixture = TestBed.createComponent(AdminPartnerFeed);
    fixture.componentRef.setInput('partnerId', 5);
    fixture.detectChanges();
    http.expectOne('/api/admin/partners/5/feed').flush(feed);
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture;
  }
  afterEach(() => http.verify());

  it('shows our feed link, the pull error, stats and partner games with marks', async () => {
    const fixture = await create();
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('.export-url')!.textContent).toContain(
      `/api/exchange/${KEY}/games.json`,
    );
    expect(el.querySelector('.feed-error')!.textContent).toContain(
      'admin.partners.feed.errors.timeout',
    );
    expect(el.querySelector('.stats')!.textContent).toContain('admin.partners.feed.stats');
    expect(el.querySelector('[data-ext-game="3"]')!.textContent).toContain(
      'admin.partners.feed.textBlocked',
    );
  });

  it('saves the settings; an empty address turns the import off', async () => {
    const fixture = await create();
    const el = fixture.nativeElement as HTMLElement;
    const input = el.querySelector<HTMLInputElement>('input[type="url"]')!;
    input.value = ' ';
    input.dispatchEvent(new Event('input'));
    el.querySelector<HTMLButtonElement>('button.save')!.click();
    const req = http.expectOne('/api/admin/partners/5/feed');
    expect(req.request.method).toBe('PUT');
    expect(req.request.body).toEqual({
      importUrl: null,
      importEnabled: false,
      exportEnabled: true,
    });
    req.flush({ ...FEED, importUrl: null, importEnabled: false, games: [] });
  });

  it('a non-https address is not sent', async () => {
    const fixture = await create();
    const el = fixture.nativeElement as HTMLElement;
    const input = el.querySelector<HTMLInputElement>('input[type="url"]')!;
    input.value = 'http://partner.example/feed.json';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    el.querySelector<HTMLButtonElement>('button.save')!.click();
    http.expectNone('/api/admin/partners/5/feed');
    expect(el.querySelector('.field-error')).not.toBeNull();
  });

  it('pull now, new key and hide a game', async () => {
    const fixture = await create();
    const el = fixture.nativeElement as HTMLElement;
    el.querySelector<HTMLButtonElement>('button.pull')!.click();
    http.expectOne('/api/admin/partners/5/feed/pull').flush(FEED);
    await fixture.whenStable();
    fixture.detectChanges();
    el.querySelector<HTMLButtonElement>('button.rotate')!.click();
    http.expectOne('/api/admin/partners/5/feed/key').flush({ ...FEED, exportKey: 'cd'.repeat(16) });
    await fixture.whenStable();
    fixture.detectChanges();
    expect(el.querySelector('.export-url')!.textContent).toContain('cd'.repeat(16));
    el.querySelector<HTMLButtonElement>('button.toggle')!.click();
    const req = http.expectOne('/api/admin/partner-games/3/hidden');
    expect(req.request.body).toEqual({ hidden: true });
    req.flush(null);
    await fixture.whenStable();
    fixture.detectChanges();
    expect(el.querySelector('[data-ext-game="3"]')!.textContent).toContain(
      'admin.partners.feed.hidden',
    );
  });
});
