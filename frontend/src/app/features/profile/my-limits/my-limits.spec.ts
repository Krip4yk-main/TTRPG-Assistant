import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { MatDialog } from '@angular/material/dialog';
import { provideRouter } from '@angular/router';
import { provideTranslateService } from '@ngx-translate/core';
import { Subject, of } from 'rxjs';
import { LEGAL_DOCS, type MeDto } from '@nri/shared';
import { AuthStore } from '../../../core/auth/auth.store';
import { SocketService } from '../../../core/realtime/socket.service';
import { MyLimits, parseLimits } from './my-limits';

const me = (myLimits: string[], limitsConsent?: boolean) =>
  ({
    id: 1,
    status: 'active',
    timezone: 'Europe/Kyiv',
    myLimits,
    limitsConsent,
  }) as unknown as MeDto;

describe('MyLimits', () => {
  let fixture: ComponentFixture<MyLimits>;
  let http: HttpTestingController;
  const el = () => fixture.nativeElement as HTMLElement;
  const settle = async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };

  const confirm = { answer: true };
  const type = (value: string) => {
    const ta = el().querySelector('textarea')!;
    ta.value = value;
    ta.dispatchEvent(new Event('input'));
  };
  const save = () => el().querySelector<HTMLButtonElement>('.actions button')!.click();
  const put = () => http.expectOne((r) => r.method === 'PUT' && r.url === '/api/me/limits');

  async function create(limits: string[], consent?: boolean) {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideTranslateService(),
        provideRouter([]),
        {
          provide: MatDialog,
          useValue: { open: () => ({ afterClosed: () => of(confirm.answer) }) },
        },
        {
          provide: SocketService,
          useValue: {
            connect: vi.fn(),
            disconnect: vi.fn(),
            on: () => new Subject(),
            sessionLost$: new Subject(),
          },
        },
      ],
    });
    TestBed.inject(AuthStore).setMe(me(limits, consent));
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(MyLimits);
    document.body.appendChild(el());
    await settle();
  }

  afterEach(() => {
    http.verify();
    el().remove();
  });

  it('is collapsed when empty', async () => {
    await create([]);
    expect(el().querySelector('details')!.open).toBe(false);
  });

  it('is open and prefilled when it has content', async () => {
    await create(['Без павуків']);
    expect(el().querySelector('details')!.open).toBe(true);
    expect(el().querySelector('textarea')!.value).toBe('Без павуків');
  });

  it('saves trimmed unique lines and updates the current user', async () => {
    await create([]);
    const ta = el().querySelector('textarea')!;
    ta.value = ' Без павуків \n\nБез павуків\nБез крові';
    ta.dispatchEvent(new Event('input'));
    el().querySelector<HTMLButtonElement>('.actions button')!.click();
    const req = http.expectOne((r) => r.method === 'PUT' && r.url === '/api/me/limits');
    expect(req.request.body).toEqual({ limits: ['Без павуків', 'Без крові'] });
    req.flush(me(['Без павуків', 'Без крові']));
    await settle();
    expect(TestBed.inject(AuthStore).me()!.myLimits).toEqual(['Без павуків', 'Без крові']);
  });

  it('rejects more than 10 lines locally without a request', async () => {
    await create([]);
    const ta = el().querySelector('textarea')!;
    ta.value = Array.from({ length: 11 }, (_, i) => `межа ${i}`).join('\n');
    ta.dispatchEvent(new Event('input'));
    el().querySelector<HTMLButtonElement>('.actions button')!.click();
    await settle();
    expect(el().querySelector('[role=alert]')).toBeTruthy();
  });

  it('без згоди непорожні не надсилає, зі згодою — з її редакцією', async () => {
    await create([], false);
    type('Без павуків');
    save();
    await settle();
    const alert = el().querySelector('[role=alert]')!;
    expect(alert.textContent).toContain('myLimits.consent.required');
    expect(alert.closest('[aria-live=polite]')).toBeNull();
    const box = el().querySelector<HTMLInputElement>('mat-checkbox input')!;
    expect(box.required).toBe(true);
    expect(box.getAttribute('aria-describedby')).toContain(alert.id);
    expect(document.activeElement).toBe(box);
    el().querySelector<HTMLInputElement>('mat-checkbox input')!.click();
    save();
    const req = put();
    expect(req.request.body).toEqual({ limits: ['Без павуків'], consent: LEGAL_DOCS.limits });
    req.flush(me(['Без павуків'], true));
    await settle();
    expect(el().querySelector('mat-checkbox')).toBeNull();
    expect(el().querySelector('.given')).not.toBeNull();
  });

  it('чинна згода вдруге не надсилається', async () => {
    await create(['Без павуків'], true);
    type('Без крові');
    save();
    const req = put();
    expect(req.request.body).toEqual({ limits: ['Без крові'] });
    req.flush(me(['Без крові'], true));
  });

  it('старий бекенд (поля немає): без згоди й відкликання', async () => {
    await create(['Без павуків']);
    expect(el().querySelector('mat-checkbox, .withdraw, .given')).toBeNull();
  });

  it('збережені до згоди: пояснення, текст на місці, видалити можна без згоди', async () => {
    await create(['Без павуків'], false);
    expect(el().querySelector('.old')).not.toBeNull();
    expect(el().querySelector('textarea')!.value).toBe('Без павуків');
    el().querySelector<HTMLButtonElement>('.withdraw')!.click();
    await settle();
    const req = put();
    expect(req.request.body).toEqual({ limits: [] });
    req.flush(me([], false));
    await settle();
    expect(el().textContent).toContain('myLimits.consent.deleted');
  });

  it('відкликання: підтвердження, порожній список, повідомлення', async () => {
    await create(['Без павуків'], true);
    confirm.answer = false;
    el().querySelector<HTMLButtonElement>('.withdraw')!.click();
    await settle();
    http.expectNone((r) => r.url === '/api/me/limits');
    confirm.answer = true;
    el().querySelector<HTMLButtonElement>('.withdraw')!.click();
    await settle();
    put().flush(me([], false));
    await settle();
    expect(el().querySelector('textarea')!.value).toBe('');
    expect(el().textContent).toContain('myLimits.consent.withdrawn');
    expect(document.activeElement).toBe(el().querySelector('.status'));
  });

  it('очищення поля за чинної згоди — відкликання з підтвердженням', async () => {
    await create(['Без павуків'], true);
    confirm.answer = false;
    type('');
    save();
    await settle();
    http.expectNone((r) => r.url === '/api/me/limits');
    confirm.answer = true;
    save();
    await settle();
    put().flush(me([], false));
    await settle();
    expect(el().textContent).toContain('myLimits.consent.withdrawn');
  });

  it('старий бекенд: очищення поля — звичайне збереження', async () => {
    await create(['Без павуків']);
    type('');
    save();
    put().flush(me([]));
    await settle();
    expect(el().textContent).toContain('myLimits.saved');
  });

  it('422 — згоду відкликано деінде: просить її знову, текст лишається', async () => {
    await create(['Без павуків'], true);
    type('Без крові');
    save();
    put().flush({ error: { code: 'LIMITS_CONSENT_REQUIRED' } }, { status: 422, statusText: 'X' });
    await settle();
    expect(el().querySelector('mat-checkbox')).not.toBeNull();
    expect(el().querySelector('textarea')!.value).toBe('Без крові');
  });

  it('parseLimits trims, drops empties and duplicates', () => {
    expect(parseLimits(' a \n\nb\na')).toEqual(['a', 'b']);
  });
});
