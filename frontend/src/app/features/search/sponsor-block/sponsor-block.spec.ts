import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { provideTranslateService } from '@ngx-translate/core';
import { PublicConfigStore } from '../../../core/config/public-config.store';
import { SponsorBlock } from './sponsor-block';

describe('SponsorBlock', () => {
  const on = signal(false);
  let http: HttpTestingController;

  function create() {
    TestBed.configureTestingModule({
      imports: [SponsorBlock],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideTranslateService(),
        { provide: PublicConfigStore, useValue: { sponsorBlock: on } },
      ],
    });
    http = TestBed.inject(HttpTestingController);
    const fixture = TestBed.createComponent(SponsorBlock);
    fixture.detectChanges();
    return fixture;
  }
  afterEach(() => http.verify());

  it('no live sponsor — no request, nothing shown', () => {
    on.set(false);
    const fixture = create();
    http.expectNone('/api/sponsor-block');
    expect((fixture.nativeElement as HTMLElement).textContent!.trim()).toBe('');
  });

  it('shows the sponsor with the label and a counted outbound link', async () => {
    on.set(true);
    const fixture = create();
    http.expectOne('/api/sponsor-block').flush({
      item: {
        id: 4,
        name: 'Крамниця кубиків',
        description: 'Кубики й набори',
        logoUrl: null,
        hasWebsite: true,
      },
    });
    const el = fixture.nativeElement as HTMLElement;
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(el.querySelector('.name')!.textContent).toContain('Крамниця кубиків');
    });
    expect(el.querySelector('.ad')!.textContent).toContain('sponsorBlock.ad');
    const a = el.querySelector<HTMLAnchorElement>('a.go')!;
    expect(a.getAttribute('href')).toBe('/api/sponsor-block/4/go');
    expect(a.rel).toContain('sponsored');
  });
});
