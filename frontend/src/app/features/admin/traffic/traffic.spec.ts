import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideTranslateService, TranslateService } from '@ngx-translate/core';
import { TRAFFIC_DAYS, TRAFFIC_METRICS, TRAFFIC_SOURCES, type TrafficDto } from '@nri/shared';
import uk from '../../../../assets/i18n/uk.json';
import { AdminTraffic } from './traffic';

const counts = { visit: 0, signup: 0, application: 0, game: 0, poll: 0 };
const ig = { source: 'ig' as const, ...counts, visit: 5, signup: 1 };
const none = { source: 'none' as const, ...counts, poll: 7 };
const data: TrafficDto = {
  from: '2026-12-08',
  to: '2026-12-14',
  sources: [ig, none],
  days: [
    {
      day: '2026-12-14',
      ...counts,
      visit: 3,
      signup: 1,
      poll: 7,
      sources: [{ ...ig, visit: 3 }, none],
    },
    { day: '2026-12-08', ...counts, visit: 2, sources: [{ ...ig, visit: 2, signup: 0 }] },
  ],
};

describe('AdminTraffic', () => {
  let fixture: ComponentFixture<AdminTraffic>;
  let http: HttpTestingController;
  let el: HTMLElement;

  const settle = async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };
  const cells = (row: string) =>
    [...el.querySelectorAll(`${row} td`)].map((c) => c.textContent!.trim());

  beforeEach(async () => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideTranslateService({ fallbackLang: 'uk' }),
      ],
    });
    const translate = TestBed.inject(TranslateService);
    translate.setTranslation('uk', uk);
    translate.use('uk');
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(AdminTraffic);
    el = fixture.nativeElement;
    await settle();
  });
  afterEach(() => http.verify());

  it('sums by source and by day; visits without a tag are unknown, not zero', async () => {
    http.expectOne('/api/admin/traffic?days=7').flush(data);
    await settle();
    expect(cells('[data-source="ig"]')).toEqual(['5', '1', '0', '0', '0']);
    expect(cells('[data-source="none"]')).toEqual(['—', '0', '0', '0', '7']);
    expect(cells('tfoot')).toEqual(['5', '1', '0', '0', '7']);
    expect(cells('[data-day="2026-12-14"]')).toEqual(['3', '1', '0', '0', '7']);
    expect(el.textContent).not.toMatch(/admin\.traffic/);
  });

  it('one source in «by day»', async () => {
    http.expectOne('/api/admin/traffic?days=7').flush(data);
    await settle();
    fixture.componentInstance['only'].set('none');
    await settle();
    expect(el.querySelectorAll('[data-day]').length).toBe(1);
    expect(cells('[data-day="2026-12-14"]')).toEqual(['0', '0', '0', '0', '7']);
  });

  it('empty period and a failed load with a retry', async () => {
    http.expectOne('/api/admin/traffic?days=7').flush({ ...data, sources: [], days: [] });
    await settle();
    expect(el.querySelector('.empty')).not.toBeNull();
    fixture.componentInstance['pick'](30);
    http
      .expectOne('/api/admin/traffic?days=30')
      .flush(null, { status: 500, statusText: 'Server Error' });
    await settle();
    el.querySelector<HTMLButtonElement>('.load-error button')!.click();
    http.expectOne('/api/admin/traffic?days=30').flush(data);
    await settle();
    expect(el.querySelector('.load-error')).toBeNull();
  });

  it('every source, metric and period has a name', () => {
    http.expectOne('/api/admin/traffic?days=7').flush(data);
    const t = uk.admin.traffic;
    expect(Object.keys(t.sources).sort()).toEqual([...TRAFFIC_SOURCES].sort());
    expect(Object.keys(t.metrics)).toEqual([...TRAFFIC_METRICS]);
    expect(Object.keys(t.days).map(Number)).toEqual([...TRAFFIC_DAYS]);
  });
});
