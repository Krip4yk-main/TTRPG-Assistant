import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { provideTranslateService } from '@ngx-translate/core';
import type { ClubEventDto } from '@nri/shared';
import { CatalogStore } from '../../../core/catalog/catalog.store';
import { ClubEvents } from './club-events';

const event: ClubEventDto = {
  id: 5,
  clubId: 3,
  title: 'Субота настолок',
  description: '',
  place: '',
  startTime: '18:00',
  durationMinutes: 240,
  repeat: 'weekly',
  weekdays: [5],
  intervalWeeks: 1,
  startsOn: '2026-12-01',
  endsOn: null,
  skips: [],
  tables: [],
  upcoming: ['2026-12-19', '2026-12-26'],
};

describe('ClubEvents', () => {
  let fixture: ComponentFixture<ClubEvents>;
  let http: HttpTestingController;
  let el: HTMLElement;

  const settle = async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };

  beforeEach(async () => {
    TestBed.configureTestingModule({
      imports: [ClubEvents],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        provideTranslateService(),
        {
          provide: CatalogStore,
          useValue: { load: () => Promise.resolve(), catalog: () => ({ systems: [] }) },
        },
      ],
    });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(ClubEvents);
    fixture.componentRef.setInput('id', '3');
    el = fixture.nativeElement as HTMLElement;
    await settle();
    http.expectOne('/api/clubs/3/events').flush({ items: [event], live: false });
    await vi.waitFor(async () => {
      await settle();
      expect(el.querySelector('[data-event="5"]')).not.toBeNull();
    });
  });

  afterEach(() => http.verify());

  it('shows upcoming dates and warns when the partnership is not live', () => {
    expect(el.querySelector('.not-live')).not.toBeNull();
    expect(el.querySelectorAll('[data-event="5"] .date:not(.skipped)')).toHaveLength(2);
  });

  it('cancels a single day', async () => {
    el.querySelector<HTMLButtonElement>('[data-date="2026-12-19"] button.skip')!.click();
    await settle();
    const req = http.expectOne('/api/club-events/5');
    expect(req.request.method).toBe('PATCH');
    expect(req.request.body).toEqual({ skip: '2026-12-19' });
    req.flush({
      items: [{ ...event, skips: ['2026-12-19'], upcoming: ['2026-12-26'] }],
      live: false,
    });
    await vi.waitFor(async () => {
      await settle();
      expect(el.querySelector('[data-skip="2026-12-19"]')).not.toBeNull();
    });
  });

  it('adds a table with the GM nickname', async () => {
    el.querySelector<HTMLButtonElement>('[data-event="5"] button.add-table')!.click();
    await settle();
    const fill = async (sel: string, v: string) => {
      const input = el.querySelector<HTMLInputElement>(sel)!;
      input.value = v;
      input.dispatchEvent(new Event('input'));
      await settle();
    };
    await fill('input.gm', ' Олена ');
    await fill('input.table-title', 'Шахта');
    el.querySelector<HTMLFormElement>('form.table-form')!.dispatchEvent(new Event('submit'));
    await settle();
    const req = http.expectOne('/api/club-events/5/tables');
    expect(req.request.body).toMatchObject({ gm: 'Олена', title: 'Шахта', seats: 4 });
    req.flush({ items: [event], live: false });
    await vi.waitFor(async () => {
      await settle();
      expect(el.textContent).toContain('clubEvents.done.tableAdded');
    });
  });
});
