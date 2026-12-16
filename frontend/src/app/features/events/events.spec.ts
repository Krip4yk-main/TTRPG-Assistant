import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { provideRouter } from '@angular/router';
import { provideTranslateService } from '@ngx-translate/core';
import type { ClubEventDayDto } from '@nri/shared';
import { AuthStore } from '../../core/auth/auth.store';
import { EventDay } from './event-day';
import { eventDateLabel, eventTimeRange } from './event-date';
import { EventsPage } from './events-page';

const day = (patch: Partial<ClubEventDayDto> = {}): ClubEventDayDto => ({
  eventId: 7,
  date: '2026-12-19',
  title: 'Субота настолок',
  description: '',
  place: 'вул. Сонячна, 5',
  startTime: '18:00',
  durationMinutes: 240,
  club: { id: 3, name: 'Дракон', city: 'Львів' },
  tables: [
    {
      id: 11,
      gm: { publicId: 'gm1', nickname: 'Олена', avatarUrl: null },
      title: 'Втрачена шахта',
      systemId: null,
      systemName: 'D&D 5e',
      seats: 2,
      note: '',
      taken: 2,
      queued: 0,
    },
  ],
  ...patch,
});

describe('event helpers', () => {
  it('formats the time range across midnight', () => {
    expect(eventTimeRange('18:00', 240)).toBe('18:00–22:00');
    expect(eventTimeRange('22:30', 120)).toBe('22:30–00:30');
    expect(eventDateLabel('2026-12-19')).toContain('19');
  });
});

describe('EventsPage', () => {
  let fixture: ComponentFixture<EventsPage>;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [EventsPage],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        provideTranslateService(),
      ],
    });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(EventsPage);
  });
  afterEach(() => http.verify());

  it('groups dates and links each event day; empty — not found', async () => {
    fixture.detectChanges();
    http
      .expectOne('/api/events')
      .flush({ items: [day(), day({ eventId: 8, date: '2026-12-26' })] });
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelectorAll('section.day')).toHaveLength(2);
    });
    const link = fixture.nativeElement.querySelector('[data-event="7"] a') as HTMLAnchorElement;
    expect(link.getAttribute('href')).toBe('/events/7/2026-12-19');
  });

  it('no events — the page does not exist', async () => {
    fixture.detectChanges();
    http.expectOne('/api/events').flush({ items: [] });
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelector('nri-not-found')).not.toBeNull();
    });
  });
});

describe('EventDay', () => {
  let fixture: ComponentFixture<EventDay>;
  let http: HttpTestingController;
  const authed = signal(true);

  function create() {
    TestBed.configureTestingModule({
      imports: [EventDay],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        provideTranslateService(),
        {
          provide: AuthStore,
          useValue: { isAuthenticated: authed, me: () => ({ publicId: 'me1' }) },
        },
      ],
    });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(EventDay);
    fixture.componentRef.setInput('id', '7');
    fixture.componentRef.setInput('date', '2026-12-19');
  }
  afterEach(() => http.verify());

  const settle = async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };

  it('full table offers the queue; joining sends the date and the phone; no phone — asked', async () => {
    localStorage.removeItem('nri.contactPhone');
    create();
    await settle();
    http.expectOne('/api/events/7/2026-12-19').flush(day());
    await settle();
    const button = fixture.nativeElement.querySelector('button.sign') as HTMLButtonElement;
    expect(button.textContent).toContain('events.joinQueue');
    button.click();
    await settle();
    http.expectNone('/api/club-event-tables/11/signups');
    expect(fixture.nativeElement.textContent).toContain('events.phoneInvalid');
    const phone = fixture.nativeElement.querySelector('input.phone-input') as HTMLInputElement;
    phone.value = '+380 67 123 45 67';
    phone.dispatchEvent(new Event('input'));
    await settle();
    button.click();
    await settle();
    const req = http.expectOne('/api/club-event-tables/11/signups');
    expect(req.request.body).toEqual({ date: '2026-12-19', phone: '+380 67 123 45 67' });
    req.flush(
      day({ tables: [{ ...day().tables[0]!, queued: 1, mine: 'queued', queuePosition: 1 }] }),
    );
    await vi.waitFor(async () => {
      await settle();
      expect(fixture.nativeElement.textContent).toContain('events.done.queued');
    });
    expect(fixture.nativeElement.querySelector('button.cancel')).not.toBeNull();
  });

  it('guests see the tables and a login prompt, no buttons', async () => {
    authed.set(false);
    create();
    await settle();
    http.expectOne('/api/events/7/2026-12-19').flush(day());
    await settle();
    expect(fixture.nativeElement.querySelector('.login')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('button.sign')).toBeNull();
    authed.set(true);
  });

  it('a missing day shows not found', async () => {
    create();
    await settle();
    http
      .expectOne('/api/events/7/2026-12-19')
      .flush({ error: { code: 'NOT_FOUND' } }, { status: 404, statusText: 'NF' });
    await vi.waitFor(async () => {
      await settle();
      expect(fixture.nativeElement.querySelector('nri-not-found')).not.toBeNull();
    });
  });
});
