import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { provideTranslateService } from '@ngx-translate/core';
import type { SessionDto } from '@nri/shared';
import { ExtendSessionDialog, type ExtendSessionDialogData } from './extend-session-dialog';

const session: SessionDto = {
  id: 5,
  gameId: 3,
  startsAt: '2026-12-16T17:00:00.000Z',
  durationMinutes: 270,
  startWindowMinutes: null,
  status: 'scheduled',
  origin: 'rule',
  rescheduled: false,
  cancelReason: null,
  summary: null,
  summarySentAt: null,
  doneAt: null,
  myRsvp: null,
  rsvpSummary: null,
  seen: 'seen',
  xCard: false,
  autoFinishAt: '2026-12-16T22:00:00.000Z',
};

describe('ExtendSessionDialog', () => {
  const close = vi.fn();

  async function create(s: SessionDto) {
    close.mockReset();
    const data: ExtendSessionDialogData = {
      session: s,
      when: '16 груд.',
      viewerTimezone: 'Europe/Kyiv',
    };
    await TestBed.configureTestingModule({
      imports: [ExtendSessionDialog],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideTranslateService(),
        { provide: MAT_DIALOG_DATA, useValue: data },
        { provide: MatDialogRef, useValue: { close } },
      ],
    }).compileComponents();
    const fixture = TestBed.createComponent(ExtendSessionDialog);
    fixture.detectChanges();
    await fixture.whenStable();
    return {
      fixture,
      el: fixture.nativeElement as HTMLElement,
      http: TestBed.inject(HttpTestingController),
    };
  }

  it('offers 30-minute steps up to 12 h and sends the pick', async () => {
    const { fixture, el, http } = await create(session);
    const dialog = fixture.componentInstance as unknown as { options: number[] };
    // 270 хв → можна додати до 450 хв.
    expect(dialog.options[0]).toBe(30);
    expect(dialog.options.at(-1)).toBe(450);
    expect(el.querySelector('.ends')!.textContent).toContain('sessions.extend.autoAt');
    expect(el.textContent).not.toContain('sessions.extend.endsAt');
    el.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
    const req = http.expectOne('/api/sessions/5/extend');
    expect(req.request.body).toEqual({ minutes: 30 });
    req.flush({ ...session, durationMinutes: 300 });
    await fixture.whenStable();
    expect(close).toHaveBeenCalledWith(expect.objectContaining({ durationMinutes: 300 }));
  });

  it('a 12-hour session cannot grow; without automation no auto time', async () => {
    const { el } = await create({ ...session, durationMinutes: 720, autoFinishAt: undefined });
    expect(el.textContent).toContain('sessions.extend.max');
    expect(el.querySelector('button[type="submit"]')).toBeNull();
  });

  it('without automation shows no auto-finish line', async () => {
    const { el } = await create({ ...session, autoFinishAt: undefined });
    expect(el.querySelector('.ends')).toBeNull();
  });
});
