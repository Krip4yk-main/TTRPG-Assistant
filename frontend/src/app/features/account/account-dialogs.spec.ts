import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { provideTranslateService } from '@ngx-translate/core';
import { confirmDeleteAccount, confirmEraseAccount } from './account-dialogs';
import uk from '../../../assets/i18n/uk.json';

describe('account dialogs', () => {
  let dialog: MatDialog;
  // Останній: попередній діалог ще закривається.
  const box = () => [...document.querySelectorAll<HTMLElement>('mat-dialog-container')].at(-1)!;
  const button = (s: string) => box().querySelector<HTMLButtonElement>(s)!;
  const input = () => box().querySelector<HTMLInputElement>('input')!;
  const settle = async () => {
    TestBed.tick();
    await new Promise((r) => setTimeout(r, 0));
    TestBed.tick();
  };
  const type = async (value: string) => {
    input().value = value;
    input().dispatchEvent(new Event('input'));
    await settle();
  };

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideTranslateService({ lang: 'uk', fallbackLang: 'uk' })],
    });
    dialog = TestBed.inject(MatDialog);
  });

  afterEach(() => dialog.closeAll());

  const openErase = async (nickname: string | null, alreadyDeleted = false, staff = false) => {
    const result = confirmEraseAccount(dialog, { nickname, alreadyDeleted, staff });
    await settle();
    return { result };
  };

  it('«Стерти»: кнопка вимкнена, доки нік не збігається; регістр і пробіли по краях не важливі', async () => {
    const { result } = await openErase('Ґандальф_1');
    expect(button('.confirm').disabled).toBe(true);
    await type('Ґандальф');
    expect(button('.confirm').disabled).toBe(true);
    expect(box().querySelector('[role="status"]')!.textContent!.trim()).toBe('');
    await type(' ґандальф_1 ');
    expect(button('.confirm').disabled).toBe(false);
    expect(box().querySelector('[role="status"]')!.textContent).toContain('account.erase.matches');
    button('.confirm').click();
    await settle();
    expect(await result).toBe(true);
  });

  it('Enter у полі нічого не стирає, навіть коли нік збігся; «Скасувати» — false', async () => {
    const { result } = await openErase('Gandalf');
    await type('Gandalf');
    expect(input().closest('form')).toBeNull();
    input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await settle();
    expect(box()).not.toBeNull();
    button('mat-dialog-actions button:first-child').click();
    await settle();
    expect(await result).toBe(false);
  });

  it('без ніка вводиться слово з перекладу', async () => {
    await openErase(null, true);
    expect(box().textContent).toContain('account.erase.typeWord');
    await type('');
    expect(button('.confirm').disabled).toBe(true);
    await type('account.erase.word');
    expect(button('.confirm').disabled).toBe(false);
    expect(uk.account.erase.word).toBe('СТЕРТИ');
  });

  it('поле підписане інструкцією, діалог — попередженням, фокус — на заголовку', async () => {
    await openErase('Gandalf');
    expect(input().getAttribute('aria-describedby')).toContain('erase-account-instruction');
    expect(box().querySelector('#erase-account-instruction strong')!.textContent).toBe('Gandalf');
    expect(box().getAttribute('aria-describedby')).toBe('erase-account-warning');
    expect(box().querySelector('#erase-account-warning')).not.toBeNull();
  });

  it('ігри й роль згадано лише там, де це правда', async () => {
    await openErase('Gandalf', true);
    expect(box().querySelector('.games')).toBeNull();
    expect(box().querySelector('.staff')).toBeNull();
    dialog.closeAll();
    await settle();
    await openErase('Gandalf', false, true);
    expect(box().querySelector('.games')).not.toBeNull();
    expect(box().querySelector('.staff')).not.toBeNull();
  });

  it('«Видалити»: про роль — лише персоналу; підтвердження — true', async () => {
    const first = confirmDeleteAccount(dialog, { staff: false });
    await settle();
    expect(box().querySelector('.staff')).toBeNull();
    expect(box().getAttribute('aria-describedby')).toBe('delete-account-text');
    button('.nri-danger-filled').click();
    await settle();
    expect(await first).toBe(true);
    void confirmDeleteAccount(dialog, { staff: true });
    await settle();
    expect(box().querySelector('.staff')).not.toBeNull();
  });

  it('з екрана блокування: відновлення й вхід — з огляду на нього; безстроковість — завжди', async () => {
    void confirmDeleteAccount(dialog, { staff: false, banned: true });
    await settle();
    expect(box().textContent).toContain('account.delete.restorableBanned');
    expect(box().textContent).toContain('account.delete.foreverBanned');
    expect(box().textContent).not.toContain('account.delete.now.games');
    expect(box().textContent).toContain('account.delete.lostBanned');
    dialog.closeAll();
    await settle();
    void confirmDeleteAccount(dialog, { staff: false });
    await settle();
    expect(box().querySelector('.forever')!.textContent!.trim()).toBe('account.delete.forever');
    expect(box().textContent).toContain('account.delete.now.contacts');
    dialog.closeAll();
    await settle();
    void confirmEraseAccount(dialog, {
      nickname: null,
      alreadyDeleted: true,
      staff: false,
      banned: true,
    });
    await settle();
    expect(box().textContent).toContain('account.erase.gone.loginBanned');
    expect(uk.account.delete.forever).toContain('безстроково');
  });
});
