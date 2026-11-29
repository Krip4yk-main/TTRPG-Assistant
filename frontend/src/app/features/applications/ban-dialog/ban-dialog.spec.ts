import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { provideTranslateService } from '@ngx-translate/core';
import type { ApplicationDto } from '@nri/shared';
import { BanDialog } from './ban-dialog';

describe('BanDialog', () => {
  const close = vi.fn();
  const send = vi.fn();
  const application = { id: 11, status: 'rejected' } as ApplicationDto;

  async function create() {
    close.mockReset();
    send.mockReset();
    await TestBed.configureTestingModule({
      imports: [BanDialog],
      providers: [
        provideRouter([{ path: '**', children: [] }]),
        provideTranslateService({ fallbackLang: 'uk' }),
        { provide: MAT_DIALOG_DATA, useValue: { name: 'Frodo', publicId: 'pppppppppp', send } },
        { provide: MatDialogRef, useValue: { close } },
      ],
    }).compileComponents();
    const fixture = TestBed.createComponent(BanDialog);
    const settle = async () => {
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
    };
    await settle();
    const el = fixture.nativeElement as HTMLElement;
    const confirm = async () => {
      el.querySelector<HTMLButtonElement>('button.nri-danger-filled')!.click();
      await settle();
    };
    return { el, settle, confirm };
  }

  const httpError = (status: number, code?: string) =>
    new HttpErrorResponse({ status, error: code ? { error: { code } } : 'Not Found' });

  it('за замовчуванням — лише ця гра; наслідок прив’язано до кожного вибору', async () => {
    const { el, confirm } = await create();
    for (const s of ['game', 'all']) {
      const input = el.querySelector(`[data-scope="${s}"] input`)!;
      const described = el.querySelector('#' + input.getAttribute('aria-describedby'))!;
      expect(described.textContent).toContain(`games.applications.gm.ban.consequence.${s}`);
    }
    send.mockResolvedValueOnce(application);
    await confirm();
    expect(send).toHaveBeenCalledWith('game');
    expect(close).toHaveBeenCalledWith({ scope: 'game', application });
  });

  it('«в усіх моїх іграх» — all', async () => {
    const { el, settle, confirm } = await create();
    el.querySelector<HTMLInputElement>('[data-scope="all"] input')!.click();
    await settle();
    send.mockResolvedValueOnce(application);
    await confirm();
    expect(send).toHaveBeenCalledWith('all');
  });

  it('заявку вже закрито: нікого не заблоковано, посилання на профіль замість кнопки', async () => {
    const { el, settle, confirm } = await create();
    send.mockRejectedValueOnce(httpError(409, 'APPLICATION_CLOSED'));
    await confirm();
    expect(close).not.toHaveBeenCalled();
    expect(el.querySelector('[role="alert"]')!.textContent).toContain(
      'games.applications.gm.ban.closed',
    );
    const link = el.querySelector<HTMLAnchorElement>('a.to-profile')!;
    expect(link.getAttribute('href')).toBe('/users/pppppppppp');
    expect(document.activeElement).toBe(link);
    expect(el.querySelector('button.nri-danger-filled')).toBeNull();
    link.click();
    await settle();
    expect(TestBed.inject(Router).url).toBe('/users/pppppppppp');
  });

  it('інша помилка лишає діалог відкритим, спробувати можна ще раз', async () => {
    const { el, confirm } = await create();
    const alert = () => el.querySelector('[role="alert"]')!.textContent;
    send.mockRejectedValueOnce(httpError(0));
    await confirm();
    expect(alert()).toContain('shell.connectionError');
    send.mockRejectedValueOnce(httpError(404, 'NOT_FOUND'));
    await confirm();
    expect(alert()).toContain('members.blocking.notFound');
    send.mockResolvedValueOnce(application);
    await confirm();
    expect(close).toHaveBeenCalledWith({ scope: 'game', application });
  });
});
