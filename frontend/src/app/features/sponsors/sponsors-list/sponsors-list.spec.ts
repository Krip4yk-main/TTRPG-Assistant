import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Meta, Title } from '@angular/platform-browser';
import { TitleStrategy, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { TranslateService, provideTranslateService } from '@ngx-translate/core';
import type { SponsorDto } from '@nri/shared';
import uk from '../../../../assets/i18n/uk.json';
import { routes } from '../../../app.routes';
import { TranslatedTitleStrategy } from '../../../core/i18n/translated-title.strategy';
import { sponsorInitials } from '../sponsor-logo/sponsor-logo';
import { SponsorsList } from './sponsors-list';

const dice: SponsorDto = {
  id: 7,
  name: 'Кубики Дніпра',
  description: 'Крамниця кубиків і настільних ігор.',
  logoUrl: 'https://img.example/dice.png',
  websiteUrl: 'https://dice.example/',
};
const tavern: SponsorDto = {
  id: 3,
  name: 'Таверна',
  description: 'Простір для ігор.',
  logoUrl: 'https://img.example/tavern.webp',
  websiteUrl: null,
};

describe('SponsorsList', () => {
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

  async function open(items: SponsorDto[]) {
    const harness = await RouterTestingHarness.create();
    const page = await harness.navigateByUrl('/sponsors/list', SponsorsList);
    http.expectOne('/api/sponsors').flush({ items });
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(harness.routeNativeElement!.querySelector('[role="status"]')).toBeNull();
    });
    return { harness, page, el: harness.routeNativeElement! };
  }

  it('/sponsors/list is a lazy public page titled «Спонсори»', async () => {
    const route = routes.find((r) => r.path === 'sponsors/list')!;
    expect(route.loadComponent).toBeDefined();
    expect(route.component).toBeUndefined();
    expect(route.canActivate).toBeUndefined();
    const { page, el } = await open([]);
    expect(page).toBeInstanceOf(SponsorsList);
    expect(el.querySelector('h1')!.textContent).toContain('Спонсори');
    expect(TestBed.inject(Title).getTitle()).toBe('Спонсори — НРІ Асистент');
    const meta = TestBed.inject(Meta);
    expect(meta.getTag("property='og:title'")?.content).toBe('Спонсори');
    expect(meta.getTag("property='og:image'")?.content).toMatch(
      /\/assets\/promo\/nri-promo-og\.jpg$/,
    );
  });

  it('shows published sponsors in server order: logo, name, description, website', async () => {
    const { el } = await open([dice, tavern]);
    const cards = [...el.querySelectorAll<HTMLElement>('li.sponsor')];
    expect(cards.map((c) => c.getAttribute('data-sponsor'))).toEqual(['7', '3']);
    const [first, second] = cards as [HTMLElement, HTMLElement];
    expect(first.querySelector('h2')!.textContent).toContain('Кубики Дніпра');
    expect(first.textContent).toContain('Крамниця кубиків');
    const img = first.querySelector<HTMLImageElement>('nri-sponsor-logo img')!;
    expect(img.getAttribute('src')).toBe(dice.logoUrl);
    expect(img.getAttribute('alt')).toBe('Кубики Дніпра');
    expect(img.getAttribute('loading')).toBe('lazy');
    expect(img.getAttribute('referrerpolicy')).toBe('no-referrer');
    const site = first.querySelector<HTMLAnchorElement>('a.website')!;
    expect(site.getAttribute('href')).toBe('https://dice.example/');
    expect(site.getAttribute('target')).toBe('_blank');
    expect(site.getAttribute('rel')).toBe('sponsored noopener');
    expect(second.querySelector('a.website')).toBeNull();
    expect(el.querySelector('.empty')).toBeNull();
    // Під картками — запрошення стати спонсором.
    expect(el.querySelector('.become')!.textContent).toContain(uk.sponsorsList.becomeText);
    expect(el.querySelector('a.become-link')!.getAttribute('href')).toBe('/sponsors');
  });

  it('«Реклама» — коли є опис чи посилання; лише назва й логотип — без підпису', async () => {
    const { el } = await open([
      tavern,
      { ...tavern, id: 4, description: '', websiteUrl: 'https://t.example/' },
      { ...tavern, id: 5, description: '' },
    ]);
    const cards = [...el.querySelectorAll('li.sponsor')];
    expect(cards.map((c) => c.querySelector('.ad')?.textContent ?? null)).toEqual([
      'Реклама',
      'Реклама',
      null,
    ]);
    expect(cards[2]!.querySelector('.description')).toBeNull();
  });

  it('an empty list shows a friendly text and «Стати спонсором» → /sponsors', async () => {
    const { el } = await open([]);
    expect(el.querySelector('.empty')!.textContent).toContain(uk.sponsorsList.empty);
    expect(el.querySelector('li.sponsor')).toBeNull();
    const become = el.querySelector<HTMLAnchorElement>('a.become-link')!;
    expect(become.getAttribute('href')).toBe('/sponsors');
    expect(become.textContent!.trim()).toBe('Стати спонсором');
  });

  it('a broken logo turns into a neutral placeholder with initials', async () => {
    const { el, harness } = await open([dice]);
    const img = el.querySelector<HTMLImageElement>('nri-sponsor-logo img')!;
    img.dispatchEvent(new Event('error'));
    harness.detectChanges();
    expect(el.querySelector('nri-sponsor-logo img')).toBeNull();
    const fallback = el.querySelector<HTMLElement>('nri-sponsor-logo .logo-fallback')!;
    expect(fallback.getAttribute('role')).toBe('img');
    expect(fallback.getAttribute('aria-label')).toBe('Кубики Дніпра');
    expect(fallback.textContent!.trim()).toBe('КД');
  });

  it('a failed load offers a retry', async () => {
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl('/sponsors/list', SponsorsList);
    http.expectOne('/api/sponsors').flush(null, { status: 500, statusText: 'E' });
    const el = harness.routeNativeElement!;
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(el.querySelector('.load-error')).not.toBeNull();
    });
    el.querySelector<HTMLButtonElement>('.load-error button')!.click();
    http.expectOne('/api/sponsors').flush({ items: [tavern] });
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(el.querySelector('li.sponsor')).not.toBeNull();
    });
  });

  it('initials: up to two words, upper-cased; empty name → «?»', () => {
    expect(sponsorInitials('кубики дніпра та інші')).toBe('КД');
    expect(sponsorInitials('  Таверна ')).toBe('Т');
    expect(sponsorInitials('   ')).toBe('?');
  });
});
