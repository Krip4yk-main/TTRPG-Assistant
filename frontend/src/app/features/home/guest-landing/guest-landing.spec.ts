import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { provideTranslateService } from '@ngx-translate/core';
import type { SearchGameCardDto } from '@nri/shared';
import { GuestLanding, LANDING_GAMES } from './guest-landing';

const game = (id: number): SearchGameCardDto => ({
  id,
  title: `Гра ${id}`,
  summary: null,
  coverUrl: null,
  system: { id: 1, name: 'D&D 5e' },
  systemOther: null,
  genreId: 1,
  gm: { publicId: 'zzzzzzzzzz', nickname: 'Gandalf', avatarUrl: null },
  format: 'online',
  city: null,
  nextSessionAt: '2027-03-02T17:00:00.000Z',
  nextSessionWindowMinutes: null,
  timezone: 'Europe/Kyiv',
  freeSlots: 2,
  maxPlayers: 5,
  priceUah: null,
  ageRating: 'none',
  kind: 'campaign',
  language: 'uk',
  sessionsEstimate: null,
  playStyles: [],
  status: 'recruiting',
  gmRating: null,
});

describe('GuestLanding', () => {
  async function open(items: unknown[] | 'error') {
    await TestBed.configureTestingModule({
      imports: [GuestLanding],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        provideTranslateService(),
      ],
    }).compileComponents();
    const fixture = TestBed.createComponent(GuestLanding);
    fixture.detectChanges();
    const http = TestBed.inject(HttpTestingController);
    const req = http.expectOne('/api/games/search');
    expect(req.request.body).toEqual({ hasFreeSlots: true, sort: 'soonest', limit: 12 });
    if (items === 'error') req.flush(null, { status: 500, statusText: 'E' });
    else req.flush({ items, nextCursor: null });
    // Каталог жанрів для карток.
    for (const r of http.match('/api/catalog')) {
      r.flush({ systems: [], genres: [], contentWarnings: [] });
    }
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  it('the pitch, both doors, the comparison and the call to try it', async () => {
    const el = await open([game(1)]);
    expect(el.querySelector('h1')!.textContent).toContain('landing.title');
    expect(el.querySelector('a.cta-time')!.getAttribute('href')).toBe('/time');
    expect(el.querySelector('a.cta-games')!.getAttribute('href')).toBe('/games');
    expect(el.querySelectorAll('.door')).toHaveLength(2);
    expect(el.querySelectorAll('.compare tbody tr')).toHaveLength(4);
    expect(el.querySelectorAll('.pick .cell')).toHaveLength(28);
    expect(el.querySelector('.try')).not.toBeNull();
    // Добірки для пошуковиків і людей: сталі й найбільші міста.
    const links = [...el.querySelectorAll('.collections a')].map((a) => a.getAttribute('href'));
    expect(links.slice(0, 3)).toEqual(['/games/online', '/games/newcomers', '/games/oneshots']);
    expect(links).toContain('/games/city/kyiv');
    expect(links).toHaveLength(9);
    expect(JSON.parse(document.getElementById('nri-website-ld')!.textContent!)['@type']).toBe(
      'WebSite',
    );
  });

  it('recruiting games: at most six, restricted ones left out', async () => {
    const restricted = { id: 99, title: 'X', gm: game(1).gm, ageRating: '18+', restricted: true };
    const el = await open([restricted, ...Array.from({ length: 8 }, (_, i) => game(i + 1))]);
    expect(el.querySelectorAll('.games nri-game-card')).toHaveLength(LANDING_GAMES);
    expect(el.textContent).not.toContain('Гра 7');
  });

  it('no recruiting games (or an error) — no empty block', async () => {
    expect((await open([])).querySelector('.games')).toBeNull();
    TestBed.resetTestingModule();
    expect((await open('error')).querySelector('.games')).toBeNull();
  });
});
