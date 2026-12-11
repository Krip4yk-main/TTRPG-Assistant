import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { provideTranslateService } from '@ngx-translate/core';
import type { CatalogDto, PublicGameDto, SearchGameCardDto } from '@nri/shared';
import { SIMILAR_LIMIT, SimilarGames } from './similar-games';

const catalog = {
  systems: [{ id: 3, slug: 'pf2e', name: 'Pathfinder 2e' }],
  genres: [],
  contentWarnings: [],
} as unknown as CatalogDto;

const card = (id: number): SearchGameCardDto =>
  ({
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
  }) as SearchGameCardDto;

describe('SimilarGames', () => {
  let fixture: ComponentFixture<SimilarGames>;
  let http: HttpTestingController;
  const el = () => fixture.nativeElement as HTMLElement;
  const settle = async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };

  async function open(game: Partial<PublicGameDto>) {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        provideTranslateService(),
      ],
    });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(SimilarGames);
    fixture.componentRef.setInput('game', { id: 7, format: 'online', ...game } as PublicGameDto);
    await settle();
    http.expectOne('/api/catalog').flush(catalog);
  }
  const searches = () => http.match('/api/games/search');

  afterEach(() => http.match(() => true));

  it('the same system first, without the game itself; the link goes to the system collection', async () => {
    await open({ system: { id: 3, name: 'Pathfinder 2e' } } as Partial<PublicGameDto>);
    const [req] = searches();
    expect(req!.request.body).toEqual({
      systemIds: [3],
      sort: 'soonest',
      limit: SIMILAR_LIMIT + 1,
    });
    req!.flush({ items: [card(7), card(1), card(2), card(3)], nextCursor: null });
    await settle();
    expect(searches()).toHaveLength(0);
    expect(el().querySelectorAll('nri-game-card')).toHaveLength(3);
    expect(el().querySelector('.more a')!.getAttribute('href')).toBe('/games/system/pf2e');
  });

  it('too few in the system — adds games of the same format', async () => {
    await open({ system: { id: 3, name: 'Pathfinder 2e' } } as Partial<PublicGameDto>);
    searches()[0]!.flush({ items: [card(1)], nextCursor: null });
    await settle();
    const [byFormat] = searches();
    expect(byFormat!.request.body).toMatchObject({ format: 'online' });
    byFormat!.flush({ items: [card(1), card(4)], nextCursor: null });
    await settle();
    expect(el().querySelectorAll('nri-game-card')).toHaveLength(2);
  });

  it('nothing found or errors — no block at all; no system — the online collection', async () => {
    await open({ system: null, systemOther: 'Своя' } as Partial<PublicGameDto>);
    const [req] = searches();
    expect(req!.request.body).toMatchObject({ format: 'online' });
    req!.flush(null, { status: 500, statusText: 'err' });
    await settle();
    expect(el().querySelector('.similar')).toBeNull();
  });
  it('an in-person game without a catalog system links to its city, or to the in-person search', async () => {
    await open({
      system: null,
      systemOther: 'Своя',
      format: 'offline',
      city: 'Львів',
    } as Partial<PublicGameDto>);
    searches()[0]!.flush({ items: [card(1)], nextCursor: null });
    await settle();
    expect(el().querySelector('.more a')!.getAttribute('href')).toBe('/games/city/lviv');
    TestBed.resetTestingModule();
    await open({
      system: null,
      systemOther: 'Своя',
      format: 'offline',
      city: 'Бровари',
    } as Partial<PublicGameDto>);
    searches()[0]!.flush({ items: [card(1)], nextCursor: null });
    await settle();
    expect(el().querySelector('.more a')!.getAttribute('href')).toBe(
      '/games?format=offline&city=%D0%91%D1%80%D0%BE%D0%B2%D0%B0%D1%80%D0%B8',
    );
  });
});
