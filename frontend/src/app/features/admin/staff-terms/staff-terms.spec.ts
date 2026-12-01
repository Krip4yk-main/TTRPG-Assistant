import { TestBed } from '@angular/core/testing';
import { provideTranslateService } from '@ngx-translate/core';
import { LEGAL_DOCS, type MeDto } from '@nri/shared';
import { of, throwError } from 'rxjs';
import { AuthApi } from '../../../core/auth/auth.api';
import { AuthStore } from '../../../core/auth/auth.store';
import { StaffTerms } from './staff-terms';

describe('StaffTerms', () => {
  async function open(acceptLegal: () => unknown) {
    const setMe = vi.fn();
    const accept = vi.fn(acceptLegal);
    await TestBed.configureTestingModule({
      imports: [StaffTerms],
      providers: [
        provideTranslateService(),
        { provide: AuthApi, useValue: { acceptLegal: accept } },
        { provide: AuthStore, useValue: { setMe } },
      ],
    }).compileComponents();
    const fixture = TestBed.createComponent(StaffTerms);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    el.querySelector<HTMLButtonElement>('.accept')!.click();
    await fixture.whenStable();
    fixture.detectChanges();
    return { el, setMe, accept };
  }

  it('приймає чинну редакцію й оновлює акаунт', async () => {
    const me = { staffPending: false } as MeDto;
    const { setMe, accept, el } = await open(() => of(me));
    expect(accept).toHaveBeenCalledWith({ doc: 'staff', version: LEGAL_DOCS.staff });
    expect(setMe).toHaveBeenCalledWith(me);
    expect(el.querySelector('[role=alert]')).toBeNull();
  });

  it('збій — повідомлення, кнопка знову доступна', async () => {
    const { el, setMe } = await open(() => throwError(() => new Error('x')));
    expect(setMe).not.toHaveBeenCalled();
    expect(el.querySelector('[role=alert]')).not.toBeNull();
    expect(el.querySelector<HTMLButtonElement>('.accept')!.disabled).toBe(false);
  });
});
