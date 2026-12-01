import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { provideTranslateService } from '@ngx-translate/core';
import { PublicConfigStore } from '../../../core/config/public-config.store';
import { LegalContact } from './legal-contact';

describe('LegalContact', () => {
  async function open(owner: object | null) {
    await TestBed.configureTestingModule({
      imports: [LegalContact],
      providers: [
        provideRouter([]),
        provideTranslateService(),
        {
          provide: PublicConfigStore,
          useValue: {
            contactEmail: signal('a@b.example'),
            owner: signal(owner),
            loaded: signal(true),
            failed: signal(false),
          },
        },
      ],
    }).compileComponents();
    const fixture = TestBed.createComponent(LegalContact);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  it('реквізити з налаштувань сервера', async () => {
    const el = await open({
      name: 'Тест Тестович',
      address: 'Львів',
      phone: '+380 (00) 000-00-00',
    });
    expect(el.textContent).toContain('Тест Тестович');
    expect(el.querySelector('.address')!.textContent).toBe('Львів');
    expect(el.querySelector('.phone a')!.getAttribute('href')).toBe('tel:+380000000000');
  });

  it('не задано — коротка назва без порожніх рядків', async () => {
    const el = await open({ name: null, address: null, phone: null });
    expect(el.textContent).toContain('ФОП');
    expect(el.querySelector('.address')).toBeNull();
    expect(el.querySelector('.phone')).toBeNull();
  });
});
