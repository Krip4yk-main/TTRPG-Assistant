import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { provideTranslateService } from '@ngx-translate/core';
import type { PartnerGameDto, SearchFiltersInput } from '@nri/shared';
import { AuthStore } from '../../../core/auth/auth.store';
import { PublicConfigStore } from '../../../core/config/public-config.store';
import { PARTNER_GAMES_HIDDEN_KEY, PartnerGames } from './partner-games';

const GAME: PartnerGameDto = {
  id: 7,
  partner: { name: 'Інший сайт' },
  title: 'Підземелля дракона',
  system: 'D&D 5e',
  format: 'offline',
  city: 'Львів',
  platform: null,
  startsAt: '2027-03-02T17:00:00.000Z',
  seats: { free: 2, total: 5 },
  language: 'uk',
  ageRating: '16+',
  priceUah: 0,
  gm: 'Майстер',
  description: 'Пригода для новачків',
};

describe('PartnerGames', () => {
  const on = signal(false);
  let http: HttpTestingController;

  function create(filters: SearchFiltersInput | null = { priceMode: 'any', limit: 20 }) {
    TestBed.configureTestingModule({
      imports: [PartnerGames],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideTranslateService(),
        { provide: PublicConfigStore, useValue: { gameExchange: on } },
        { provide: AuthStore, useValue: { me: signal({ timezone: 'Europe/Kyiv' }) } },
      ],
    });
    http = TestBed.inject(HttpTestingController);
    const fixture = TestBed.createComponent(PartnerGames);
    fixture.componentRef.setInput('filters', filters);
    fixture.detectChanges();
    return fixture;
  }
  beforeEach(() => localStorage.removeItem(PARTNER_GAMES_HIDDEN_KEY));
  afterEach(() => http.verify());

  it('no exchange — no request, nothing shown', () => {
    on.set(false);
    const fixture = create();
    http.expectNone('/api/partner-games/search');
    expect((fixture.nativeElement as HTMLElement).textContent!.trim()).toBe('');
  });

  it('sends the same filters without cursor and limit; shows the label and a counted link', async () => {
    on.set(true);
    const fixture = create({ priceMode: 'free', limit: 20, cursor: 'x', format: 'offline' });
    const req = http.expectOne('/api/partner-games/search');
    expect(req.request.body).toEqual({ priceMode: 'free', format: 'offline' });
    req.flush({ applicable: true, items: [GAME] });
    const el = fixture.nativeElement as HTMLElement;
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(el.querySelector('.title')!.textContent).toContain('Підземелля дракона');
    });
    expect(el.querySelector('.from')!.textContent).toContain('partnerGames.label');
    const a = el.querySelector<HTMLAnchorElement>('a.title')!;
    expect(a.getAttribute('href')).toBe('/api/partner-games/7/go');
    expect(a.target).toBe('_blank');
    expect(el.querySelector('.facts')!.textContent).toContain('Львів');
  });

  it('a filter it cannot apply — nothing shown', async () => {
    on.set(true);
    const fixture = create();
    http.expectOne('/api/partner-games/search').flush({ applicable: false, items: [] });
    await fixture.whenStable();
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).querySelector('.partner-games')).toBeNull();
  });

  it('the player hides the block; it is remembered and can be shown again', async () => {
    on.set(true);
    const fixture = create();
    http.expectOne('/api/partner-games/search').flush({ applicable: true, items: [GAME] });
    const el = fixture.nativeElement as HTMLElement;
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(el.querySelector('.hide')).not.toBeNull();
    });
    el.querySelector<HTMLButtonElement>('.hide')!.click();
    fixture.detectChanges();
    expect(localStorage.getItem(PARTNER_GAMES_HIDDEN_KEY)).toBe('1');
    expect(el.querySelector('.partner-games')).toBeNull();
    expect(el.querySelector('.hidden-note')).not.toBeNull();
    el.querySelector<HTMLButtonElement>('.hidden-note button')!.click();
    fixture.detectChanges();
    http.expectOne('/api/partner-games/search').flush({ applicable: true, items: [GAME] });
    expect(localStorage.getItem(PARTNER_GAMES_HIDDEN_KEY)).toBeNull();
  });
});
