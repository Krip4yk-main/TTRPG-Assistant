import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Meta, Title } from '@angular/platform-browser';
import { TitleStrategy, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { TranslateService, provideTranslateService } from '@ngx-translate/core';
import type { PartnerDto } from '@nri/shared';
import uk from '../../../assets/i18n/uk.json';
import { routes } from '../../app.routes';
import { TranslatedTitleStrategy } from '../../core/i18n/translated-title.strategy';
import { Partners } from './partners';

const club: PartnerDto = {
  id: 4,
  name: 'Клуб Дракон',
  kind: 'club',
  city: 'Львів',
  description: 'Ігри щосуботи.',
  logoUrl: null,
  websiteUrl: 'https://club.example/',
};

describe('Partners page', () => {
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter(routes),
        provideTranslateService({ fallbackLang: 'uk' }),
        { provide: TitleStrategy, useExisting: TranslatedTitleStrategy },
      ],
    });
    TestBed.inject(TranslateService).setTranslation('uk', uk);
    TestBed.inject(TranslateService).use('uk');
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  async function open(items: PartnerDto[]) {
    const harness = await RouterTestingHarness.create();
    const page = await harness.navigateByUrl('/partners', Partners);
    http.expectOne('/api/partners').flush({ items });
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(harness.routeNativeElement!.querySelector('[role="status"]')).toBeNull();
    });
    return { page, el: harness.routeNativeElement! };
  }

  it('/partners is a lazy public page with labelled partner cards', async () => {
    const route = routes.find((r) => r.path === 'partners')!;
    expect(route.loadComponent).toBeDefined();
    expect(route.canActivate).toBeUndefined();
    const { el } = await open([club]);
    expect(el.querySelector('h1')!.textContent).toContain('Партнери');
    expect(TestBed.inject(Title).getTitle()).toBe('Партнери — НРІ Асистент');
    const card = el.querySelector<HTMLElement>('[data-partner="4"]')!;
    expect(card.textContent).toContain('Клуб Дракон');
    expect(card.querySelector('.ad')!.textContent).toContain('Партнер');
    expect(card.textContent).toContain('Клуб');
    expect(card.textContent).toContain('Львів');
    const link = card.querySelector<HTMLAnchorElement>('a.website')!;
    expect(link.getAttribute('href')).toBe('https://club.example/');
    expect(link.getAttribute('rel')).toBe('sponsored noopener');
  });

  it('without partners the page does not exist: not-found is shown', async () => {
    const { el } = await open([]);
    expect(el.querySelector('nri-not-found')).not.toBeNull();
    expect(el.querySelector('[data-partner]')).toBeNull();
    expect(TestBed.inject(Meta).getTag('name="robots"')?.content).toBe('noindex');
  });
});
