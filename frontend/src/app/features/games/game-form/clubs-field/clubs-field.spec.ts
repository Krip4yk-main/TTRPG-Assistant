import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideTranslateService } from '@ngx-translate/core';
import { AuthStore } from '../../../../core/auth/auth.store';
import { GameClubsField } from './clubs-field';

describe('GameClubsField', () => {
  let fixture: ComponentFixture<GameClubsField>;
  let http: HttpTestingController;
  const me = signal<{ clubs?: true } | null>({ clubs: true });

  const settle = async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };

  function create(gameId: number | null) {
    TestBed.configureTestingModule({
      imports: [GameClubsField],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideTranslateService(),
        { provide: AuthStore, useValue: { me } },
      ],
    });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(GameClubsField);
    fixture.componentRef.setInput('gameId', gameId);
  }

  afterEach(() => http.verify());

  it('without clubs: no section and no request', async () => {
    me.set({});
    create(null);
    await settle();
    expect(fixture.nativeElement.querySelector('fieldset')).toBeNull();
    me.set({ clubs: true });
  });

  it('existing game: loads the choice and saves only when it changed', async () => {
    create(7);
    await settle();
    http.expectOne('/api/games/7/clubs').flush({
      mainId: 1,
      partnerIds: [],
      options: [
        { id: 1, name: 'Арка' },
        { id: 2, name: 'Брама' },
      ],
    });
    await vi.waitFor(async () => {
      await settle();
      expect(fixture.nativeElement.querySelector('fieldset')).not.toBeNull();
    });
    const cmp = fixture.componentInstance;
    await cmp.save(7);
    http.expectNone('/api/games/7/clubs');
    (cmp as unknown as { setPartners(ids: number[]): void }).setPartners([2]);
    const saving = cmp.save(7);
    const req = http.expectOne((r) => r.method === 'PUT' && r.url === '/api/games/7/clubs');
    expect(req.request.body).toEqual({ mainId: 1, partnerIds: [2] });
    req.flush({ mainId: 1, partnerIds: [2], options: [] });
    await saving;
  });

  it('choosing «outside a club» drops partner clubs', async () => {
    create(null);
    await settle();
    http.expectOne('/api/clubs/options').flush({
      mainId: null,
      partnerIds: [],
      options: [{ id: 1, name: 'Арка' }],
    });
    await settle();
    const cmp = fixture.componentInstance as unknown as {
      setMain(id: number | null): void;
      setPartners(ids: number[]): void;
      save(id: number): Promise<void>;
    };
    cmp.setMain(1);
    cmp.setMain(null);
    const saving = cmp.save(9);
    // Нічого не змінилось відносно сервера (поза клубом) — запиту немає.
    await saving;
    http.expectNone('/api/games/9/clubs');
  });
});
