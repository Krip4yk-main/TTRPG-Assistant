import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { provideTranslateService } from '@ngx-translate/core';
import type { SessionDto } from '@nri/shared';
import {
  RECORD_NOT_HELD,
  SessionRecordDialog,
  type SessionRecordDialogData,
} from './session-record-dialog';

const session = {
  id: 9,
  gameId: 3,
  startsAt: '2026-11-01T17:00:00.000Z',
  durationMinutes: 240,
  status: 'done',
} as SessionDto;
const people = [
  { publicId: 'aa', nickname: 'Ліра', present: true, left: false },
  { publicId: 'bb', nickname: 'Тарас', present: false, left: true },
];

describe('SessionRecordDialog (План 81)', () => {
  let fixture: ComponentFixture<SessionRecordDialog>;
  let http: HttpTestingController;
  let el: HTMLElement;
  const close = vi.fn();
  const settle = async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };
  async function setup(data: Partial<SessionRecordDialogData>) {
    close.mockReset();
    await TestBed.configureTestingModule({
      imports: [SessionRecordDialog],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideTranslateService(),
        { provide: MatDialogRef, useValue: { close } },
        {
          provide: MAT_DIALOG_DATA,
          useValue: {
            gameId: 3,
            session: null,
            timezone: 'Europe/Kyiv',
            viewerTimezone: 'Europe/Kyiv',
            ...data,
          },
        },
      ],
    }).compileComponents();
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(SessionRecordDialog);
    el = fixture.nativeElement as HTMLElement;
    await settle();
    const url = data.session
      ? '/api/games/3/session-people?session=9'
      : '/api/games/3/session-people';
    http.expectOne(url).flush({ people });
    await settle();
  }
  const type = async (selector: string, value: string) => {
    const input = el.querySelector<HTMLInputElement>(selector)!;
    input.value = value;
    input.dispatchEvent(new Event('input'));
    input.dispatchEvent(new Event('blur'));
    await settle();
  };
  const submit = async () => {
    el.querySelector('form')!.dispatchEvent(new Event('submit'));
    await settle();
  };
  afterEach(() => http.verify());

  it('edit: prefilled in the game zone, former players too; sends the whole record', async () => {
    await setup({ session });
    expect(el.querySelector<HTMLInputElement>('input.date')!.value).toBe('01.11.2026');
    expect(el.querySelector<HTMLInputElement>('input.time')!.value).toBe('19:00');
    const boxes = [...el.querySelectorAll<HTMLInputElement>('.members input')];
    expect(boxes.map((b) => b.checked)).toEqual([true, false]);
    expect(el.textContent).toContain('sessions.record.left');
    expect(el.querySelector('textarea')).toBeNull();
    boxes[1]!.click();
    await type('input.time', '18:30');
    await submit();
    const req = http.expectOne('/api/sessions/9/record');
    expect(req.request.method).toBe('PUT');
    expect(req.request.body).toEqual({
      startsAt: '2026-11-01T16:30:00.000Z',
      durationMinutes: 240,
      attendance: [
        { publicId: 'aa', present: true },
        { publicId: 'bb', present: true },
      ],
    });
    req.flush(session);
    await settle();
    expect(close).toHaveBeenCalledWith(session);
  });

  it('add: date required, the future refused, then posts with the summary', async () => {
    await setup({});
    await submit();
    expect(close).not.toHaveBeenCalled();
    await type('input.date', '01.01.2090');
    await type('input.time', '19:00');
    await submit();
    http.expectNone('/api/games/3/past-sessions');
    await type('input.date', '05.10.2024');
    await type('textarea', 'Початок історії');
    await submit();
    const req = http.expectOne('/api/games/3/past-sessions');
    expect(req.request.body).toMatchObject({
      startsAt: '2024-10-05T16:00:00.000Z',
      summary: 'Початок історії',
    });
    req.flush({ error: { code: 'GAME_INVALID_TRANSITION' } }, { status: 409, statusText: 'C' });
    await settle();
    expect(el.textContent).toContain('errors.GAME_INVALID_TRANSITION');
  });

  it('another viewer zone: shows the chosen moment in it', async () => {
    await setup({ session, viewerTimezone: 'Europe/Warsaw' });
    expect(el.querySelector('.preview')).not.toBeNull();
  });

  it('«not held» leaves the decision to the list', async () => {
    await setup({ session });
    el.querySelector<HTMLButtonElement>('.not-held')!.click();
    expect(close).toHaveBeenCalledWith(RECORD_NOT_HELD);
  });
});
