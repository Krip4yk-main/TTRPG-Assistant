import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { provideTranslateService } from '@ngx-translate/core';
import type { OwnedVenueDto } from '@nri/shared';
import { ClubVenue } from './club-venue';

const dto: OwnedVenueDto = {
  venue: {
    id: 4,
    name: 'Таверна',
    city: 'Львів',
    address: 'вул. Сонячна, 5',
    hours: '',
    conditions: '',
    tablesCount: 6,
    dataUpdatedAt: '2026-12-16T10:00:00.000Z',
    stale: false,
    contacts: '+380 44 000 00 00',
    quiet: [
      { id: 1, weekday: 5, start: '12:00', end: '16:00', offer: '−20% на напої', until: null },
    ],
  },
  live: true,
  requests: [
    {
      gameId: 9,
      gameTitle: 'Шахта',
      draft: false,
      gm: { publicId: 'gm1', nickname: 'Олена' },
      nextSessionAt: null,
      status: 'requested',
      note: 'Стіл на 5',
      answer: '',
      phone: '+380 67 123 45 67',
      requestedAt: '2026-12-16T10:00:00.000Z',
    },
  ],
};

describe('ClubVenue', () => {
  let fixture: ComponentFixture<ClubVenue>;
  let http: HttpTestingController;
  let el: HTMLElement;
  const settle = async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };

  beforeEach(async () => {
    TestBed.configureTestingModule({
      imports: [ClubVenue],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        provideTranslateService(),
      ],
    });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(ClubVenue);
    fixture.componentRef.setInput('id', '4');
    el = fixture.nativeElement as HTMLElement;
    await settle();
    http.expectOne('/api/clubs/4/venue').flush(dto);
    await vi.waitFor(async () => {
      await settle();
      expect(el.querySelector('[data-game="9"]')).not.toBeNull();
    });
  });
  afterEach(() => http.verify());

  it('shows the venue data and table requests with the GM note', () => {
    expect(el.querySelector<HTMLInputElement>('input.address')!.value).toBe('вул. Сонячна, 5');
    expect(el.querySelector('[data-quiet="1"]')!.textContent).toContain('−20% на напої');
    expect(el.querySelector('[data-game="9"]')!.textContent).toContain('Стіл на 5');
  });

  it('declines a request with a reason', async () => {
    const reason = el.querySelector<HTMLInputElement>('input.reason')!;
    reason.value = ' Зайнято ';
    reason.dispatchEvent(new Event('input'));
    await settle();
    el.querySelector<HTMLButtonElement>('[data-game="9"] button.decline')!.click();
    await settle();
    const req = http.expectOne('/api/clubs/4/venue/requests/9');
    expect(req.request.body).toEqual({ confirm: false, answer: 'Зайнято' });
    req.flush({
      ...dto,
      requests: [{ ...dto.requests[0]!, status: 'declined', answer: 'Зайнято' }],
    });
    await vi.waitFor(async () => {
      await settle();
      expect(el.textContent).toContain('clubVenue.done.declined');
    });
  });
});
