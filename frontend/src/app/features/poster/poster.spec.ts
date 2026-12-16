import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { provideTranslateService } from '@ngx-translate/core';
import type { PosterItemDto } from '@nri/shared';
import { PosterPage } from './poster-page';

const item = (patch: Partial<PosterItemDto> = {}): PosterItemDto => ({
  kind: 'partner_event',
  id: 5,
  date: '2026-12-19',
  startTime: '18:30',
  durationMinutes: null,
  title: 'Турнір з настолок',
  description: 'Реєстрація на місці.',
  place: 'вул. Сонячна, 1',
  url: 'https://example.com/tournament',
  partner: { id: 3, name: 'Гільдія', city: 'Київ' },
  ...patch,
});

describe('PosterPage', () => {
  let fixture: ComponentFixture<PosterPage>;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [PosterPage],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        provideTranslateService(),
      ],
    });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(PosterPage);
  });
  afterEach(() => http.verify());

  it('partner events carry the label and an outside link; open events link to the day', async () => {
    fixture.detectChanges();
    http.expectOne('/api/poster').flush({
      items: [
        item(),
        item({
          kind: 'open_event',
          id: 7,
          date: '2026-12-20',
          startTime: '18:00',
          durationMinutes: 240,
          url: null,
          title: 'Субота настолок',
        }),
      ],
    });
    const el = fixture.nativeElement as HTMLElement;
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(el.querySelectorAll('section.day')).toHaveLength(2);
    });
    const partner = el.querySelector('[data-kind="partner_event"]')!;
    expect(partner.querySelector('.ad')!.textContent).toContain('poster.ad');
    const out = partner.querySelector<HTMLAnchorElement>('a.link')!;
    expect(out.href).toBe('https://example.com/tournament');
    expect(out.rel).toContain('sponsored');
    expect(partner.textContent).toContain('Реєстрація на місці.');
    const open = el.querySelector('[data-kind="open_event"]')!;
    expect(open.querySelector('a.title')!.getAttribute('href')).toBe('/events/7/2026-12-20');
    expect(open.textContent).toContain('18:00–22:00');
  });

  it('nothing on the poster — the page does not exist', async () => {
    fixture.detectChanges();
    http.expectOne('/api/poster').flush({ items: [] });
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelector('nri-not-found')).not.toBeNull();
    });
  });
});
