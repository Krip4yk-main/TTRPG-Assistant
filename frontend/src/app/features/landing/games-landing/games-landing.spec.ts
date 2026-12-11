import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { Title } from '@angular/platform-browser';
import { provideRouter } from '@angular/router';
import { TranslateService, provideTranslateService } from '@ngx-translate/core';
import type { CatalogDto, SearchGameCardDto, SearchResultDto } from '@nri/shared';
import uk from '../../../../assets/i18n/uk.json';
import { GamesLanding, LANDING_LIMIT, type LandingKind } from './games-landing';

const catalog = {
  systems: [{ id: 3, slug: 'pf2e', name: 'Pathfinder 2e' }],
  genres: [],
  contentWarnings: [],
} as unknown as CatalogDto;

const card = (id: number): SearchGameCardDto => ({
  id,
  title: `Гра ${id}`,
  summary: null,
  coverUrl: null,
  system: { id: 3, name: 'Pathfinder 2e' },
  systemOther: null,
  genreId: 1,
  gm: { publicId: 'zzzzzzzzzz', nickname: 'Gandalf', avatarUrl: null },
  format: 'online',
  city: null,
  nextSessionAt: '2027-03-02T17:00:00.000Z',
  nextSessionWindowMinutes: null,
  timezone: 'Europe/Kyiv',
  freeSlots: 3,
  maxPlayers: 5,
  priceUah: null,
  ageRating: 'none',
  kind: 'oneshot',
  language: 'uk',
  sessionsEstimate: null,
  playStyles: [],
  status: 'recruiting',
  gmRating: null,
});

describe('GamesLanding', () => {
  let fixture: ComponentFixture<GamesLanding>;
  let http: HttpTestingController;
  const el = () => fixture.nativeElement as HTMLElement;
  const settle = async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };

  async function open(landing: LandingKind, slug?: string) {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        provideTranslateService({ fallbackLang: 'uk' }),
      ],
    });
    const translate = TestBed.inject(TranslateService);
    translate.setTranslation('uk', uk);
    translate.use('uk');
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(GamesLanding);
    fixture.componentRef.setInput('landing', landing);
    if (slug) fixture.componentRef.setInput('slug', slug);
    await settle();
    http.expectOne('/api/catalog').flush(catalog);
    await settle();
  }
  const search = () => http.expectOne('/api/games/search');
  const flushGames = async (items: unknown[], nextCursor: string | null = null) => {
    search().flush({ items, nextCursor } as unknown as SearchResultDto);
    await settle();
  };

  afterEach(() => {
    http.match(() => true);
  });

  it('online: the nearest games by the filter, the search link, the page title', async () => {
    await open('online');
    const req = search();
    expect(req.request.body).toEqual({ format: 'online', sort: 'soonest', limit: LANDING_LIMIT });
    req.flush({ items: [card(1), card(2)], nextCursor: 'c' });
    await settle();
    expect(el().querySelector('h1')!.textContent).toContain('Настільні рольові ігри онлайн');
    expect(el().querySelectorAll('nri-game-card')).toHaveLength(2);
    const ld = JSON.parse(document.getElementById('nri-collection-ld')!.textContent!);
    expect(ld['@type']).toBe('ItemList');
    expect(ld.itemListElement).toHaveLength(2);

    const all = el().querySelector<HTMLAnchorElement>('a.search')!;
    expect(all.getAttribute('href')).toBe('/games?format=online');
    expect(all.textContent).toContain('Усі ігри добірки');
    await fixture.whenStable();
    expect(TestBed.inject(Title).getTitle()).toContain('Настільні рольові ігри онлайн');
    // Інші добірки — без поточної.
    const other = [...el().querySelectorAll('nav.other .fixed a')].map((a) =>
      a.getAttribute('href'),
    );
    expect(other).toEqual(['/games/newcomers', '/games/oneshots']);
    fixture.destroy();
    expect(document.getElementById('nri-collection-ld')).toBeNull();
  });

  it('city: games in person in that city; the text says where', async () => {
    await open('city', 'kyiv');
    expect(search().request.body).toMatchObject({ format: 'offline', city: 'Київ' });
    expect(el().querySelector('h1')!.textContent).toContain('Настільні рольові ігри у Києві');
    expect(el().querySelector('a[href="/games/city/kyiv"]')).toBeNull();
    expect(el().querySelector('a[href="/games/city/lviv"]')).not.toBeNull();
  });

  it('system: found by slug in the catalog', async () => {
    await open('system', 'pf2e');
    expect(search().request.body).toMatchObject({ systemIds: [3] });
    expect(el().querySelector('h1')!.textContent).toContain('Pathfinder 2e: ігри онлайн і наживо');
  });

  it('unknown city or system: the 404 page and no search', async () => {
    await open('city', 'atlantis');
    expect(el().querySelector('nri-not-found')).not.toBeNull();
    http.expectNone('/api/games/search');
    TestBed.resetTestingModule();
    await open('system', 'nope');
    expect(el().querySelector('nri-not-found')).not.toBeNull();
    http.expectNone('/api/games/search');
  });

  it('empty: where to go next instead of «nothing found»', async () => {
    await open('newcomers');
    await flushGames([]);
    expect(el().querySelector('.empty h2')!.textContent).toContain('Поки тут порожньо');
    expect(el().querySelector('a.to-online')!.getAttribute('href')).toBe('/games/online');
    expect(el().querySelector('a.watch')!.getAttribute('href')).toBe('/games?newcomers=1');
    expect(el().querySelector('a.announce')!.getAttribute('href')).toBe('/games/new');
    expect(el().querySelector('.guide a')!.getAttribute('href')).toBe('/newcomers');
  });

  it('the online page does not send to itself when empty', async () => {
    await open('online');
    await flushGames([]);
    expect(el().querySelector('a.to-online')).toBeNull();
  });

  it('an error can be retried', async () => {
    await open('oneshots');
    search().flush(null, { status: 500, statusText: 'err' });
    await settle();
    expect(el().querySelector('[role="alert"]')!.textContent).toContain('Не вдалося');
    el().querySelector<HTMLButtonElement>('button.retry')!.click();
    await flushGames([card(5)]);
    expect(el().querySelectorAll('nri-game-card')).toHaveLength(1);
    expect(el().querySelector('a.search')!.textContent).toContain('Відкрити в пошуку');
  });
});
