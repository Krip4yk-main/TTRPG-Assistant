import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { signal, type Type } from '@angular/core';
import { provideRouter } from '@angular/router';
import { provideTranslateService } from '@ngx-translate/core';
import type { ConventionDto, ConventionSheetsDto } from '@nri/shared';
import { AuthStore } from '../../core/auth/auth.store';
import { conventionDays, conventionErrorKey } from './convention-api';
import { ConventionManage, fromKyivInput, toKyivInput } from './manage/convention-manage';
import { ConventionPage } from './page/convention-page';
import { ConventionSheets } from './sheets/convention-sheets';

const dto = (patch: Partial<ConventionDto> = {}): ConventionDto => ({
  id: 7,
  partner: { id: 3, name: 'Гільдія', contacts: '' },
  title: 'КиївКон',
  description: '',
  city: 'Київ',
  address: '',
  startsOn: '2026-12-19',
  endsOn: '2026-12-20',
  signupUntil: null,
  maxSignups: null,
  signupOpen: true,
  rooms: [{ id: 1, name: 'Зал А' }],
  slots: [
    {
      id: 11,
      roomId: 1,
      day: '2026-12-19',
      startTime: '10:00',
      endTime: '13:00',
      title: 'Втрачена шахта',
      gm: { publicId: 'gm1', nickname: 'Олена' },
      seats: 2,
      note: '',
      taken: 2,
      queued: 0,
      mine: null,
    },
  ],
  manage: false,
  ...patch,
});

function setup<T>(cmp: Type<T>, inputs: Record<string, string>) {
  TestBed.configureTestingModule({
    imports: [cmp],
    providers: [
      provideHttpClient(),
      provideHttpClientTesting(),
      provideRouter([]),
      provideTranslateService(),
      { provide: AuthStore, useValue: { isAuthenticated: signal(true) } },
    ],
  });
  const fixture = TestBed.createComponent(cmp);
  for (const [k, v] of Object.entries(inputs)) fixture.componentRef.setInput(k, v);
  fixture.detectChanges();
  return { fixture, http: TestBed.inject(HttpTestingController) };
}

const settle = async (f: ComponentFixture<unknown>) => {
  await vi.waitFor(async () => {
    f.detectChanges();
    await f.whenStable();
    f.detectChanges();
    expect((f.nativeElement as HTMLElement).querySelector('[role="status"]')).toBeNull();
  });
};

describe('convention helpers', () => {
  it('days between the first and the last; error keys by reason', () => {
    expect(conventionDays('2026-12-30', '2027-01-01')).toEqual([
      '2026-12-30',
      '2026-12-31',
      '2027-01-01',
    ]);
    expect(conventionErrorKey('VALIDATION', { reason: 'overlap' })).toBe(
      'conventions.errors.overlap',
    );
    expect(conventionErrorKey('VALIDATION', { reason: 'x' })).toBe('conventions.errors.invalid');
    expect(conventionErrorKey('NOT_FOUND', undefined)).toBe('errors.NOT_FOUND');
  });
});

describe('deadline in Kyiv time', () => {
  it('round-trips through UTC whatever the browser zone', () => {
    expect(fromKyivInput('2026-12-18T20:00')).toBe('2026-12-18T18:00:00.000Z');
    expect(toKyivInput('2026-12-18T18:00:00.000Z')).toBe('2026-12-18T20:00');
    expect(toKyivInput(null)).toBe('');
  });
});

describe('ConventionPage', () => {
  it('full slot offers the queue; overlap error shown from the server reason', async () => {
    const { fixture, http } = setup(ConventionPage, { id: '7' });
    http.expectOne('/api/conventions/7').flush(dto());
    await settle(fixture);
    const el = fixture.nativeElement as HTMLElement;
    const btn = el.querySelector<HTMLButtonElement>('[data-slot="11"] button.sign')!;
    expect(btn.textContent).toContain('conventions.joinQueue');
    btn.click();
    http
      .expectOne('/api/convention-slots/11/signups')
      .flush(
        { error: { code: 'VALIDATION', details: { reason: 'overlap' } } },
        { status: 400, statusText: 'Bad Request' },
      );
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(el.textContent).toContain('conventions.errors.overlap');
    });
    http.verify();
  });

  it('closed signup hides the buttons; organizer sees the manage link', async () => {
    const { fixture, http } = setup(ConventionPage, { id: '7' });
    http.expectOne('/api/conventions/7').flush(dto({ signupOpen: false, manage: true }));
    await settle(fixture);
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('button.sign')).toBeNull();
    expect(el.querySelector('a.manage')!.getAttribute('href')).toBe('/my-clubs/3/conventions/7');
  });
});

describe('ConventionManage', () => {
  it('adds a slot with the first room and day by default, trimmed fields', async () => {
    const { fixture, http } = setup(ConventionManage, { id: '3', cid: '7' });
    http.expectOne('/api/conventions/7').flush(dto({ manage: true }));
    await settle(fixture);
    const el = fixture.nativeElement as HTMLElement;
    const title = el.querySelector<HTMLInputElement>('input.slot-title')!;
    title.value = ' Нова гра ';
    title.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    el.querySelector<HTMLButtonElement>('button.add-slot-button')!.click();
    const req = http.expectOne('/api/conventions/7/slots');
    expect(req.request.body).toEqual({
      roomId: 1,
      day: '2026-12-19',
      startTime: '10:00',
      endTime: '13:00',
      title: 'Нова гра',
      gm: null,
      seats: 5,
      note: '',
    });
    req.flush(dto({ manage: true }));
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(el.textContent).toContain('conventions.done.slotAdded');
    });
  });

  it('not the organizer — not found', async () => {
    const { fixture, http } = setup(ConventionManage, { id: '3', cid: '7' });
    http.expectOne('/api/conventions/7').flush(dto({ manage: false }));
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect((fixture.nativeElement as HTMLElement).querySelector('.nri-alert')).not.toBeNull();
    });
  });
});

describe('ConventionSheets', () => {
  it('one sheet per slot with players and queue; the page is printable', async () => {
    const sheets: ConventionSheetsDto = {
      convention: { id: 7, title: 'КиївКон' },
      day: '2026-12-19',
      slots: [
        {
          id: 11,
          roomId: 1,
          room: 'Зал А',
          day: '2026-12-19',
          startTime: '10:00',
          endTime: '13:00',
          title: 'Втрачена шахта',
          gm: null,
          seats: 2,
          note: '',
          players: [{ publicId: 'p1', nickname: 'Андрій' }],
          queue: [{ publicId: 'p2', nickname: 'Марта' }],
        },
      ],
    };
    const { fixture, http } = setup(ConventionSheets, { id: '3', cid: '7', day: '2026-12-19' });
    http
      .expectOne(
        (r) => r.url === '/api/conventions/7/sheets' && r.params.get('day') === '2026-12-19',
      )
      .flush(sheets);
    await settle(fixture);
    const el = fixture.nativeElement as HTMLElement;
    expect(el.classList).toContain('nri-print-page');
    const sheet = el.querySelector('[data-slot="11"]')!;
    expect(sheet.textContent).toContain('Андрій');
    expect(sheet.textContent).toContain('Марта');
  });
});
