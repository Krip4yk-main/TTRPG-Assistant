import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Router, provideRouter } from '@angular/router';
import { provideTranslateService } from '@ngx-translate/core';
import { Subject } from 'rxjs';
import { DevCodeLogin } from './dev-code-login';
import { AuthStore } from '../../../core/auth/auth.store';
import { SocketService } from '../../../core/realtime/socket.service';
import { routes } from '../../../app.routes';
import { devLoginMode } from '../../../../environments/runtime-config';

const STATUS = '/api/auth/dev-login/code/status';

describe('DevCodeLogin', () => {
  let http: HttpTestingController;
  let el: HTMLElement;
  let fixture: ReturnType<typeof TestBed.createComponent<DevCodeLogin>>;

  async function render(): Promise<void> {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        provideTranslateService(),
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
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(DevCodeLogin);
    fixture.detectChanges();
    http.expectOne(STATUS).flush(null, { status: 204, statusText: 'No Content' });
    await fixture.whenStable();
    fixture.detectChanges();
    el = fixture.nativeElement as HTMLElement;
  }

  const type = (name: string, value: string) => {
    const input = el.querySelector<HTMLInputElement>(`input[formControlName="${name}"]`)!;
    input.value = value;
    input.dispatchEvent(new Event('input'));
  };
  const submit = async () => {
    el.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
    fixture.detectChanges();
    await fixture.whenStable();
  };
  const fail = async (status: number, code: string) => {
    http
      .expectOne('/api/auth/dev-login/code')
      .flush({ error: { code } }, { status, statusText: 'x' });
    await fixture.whenStable();
    fixture.detectChanges();
  };

  afterEach(() => {
    // «Мої дані» екрана блокування — власний тест.
    http.match('/api/appeals/data');
    http.verify();
  });

  it('backend reports dev login off (404): shows the disabled note instead of the form', async () => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        provideTranslateService(),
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
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(DevCodeLogin);
    fixture.detectChanges();
    http
      .expectOne(STATUS)
      .flush({ error: { code: 'NOT_FOUND' } }, { status: 404, statusText: 'x' });
    await fixture.whenStable();
    fixture.detectChanges();
    el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('form')).toBeNull();
    expect(el.textContent).toContain('login.devCode.disabled');
  });

  it('deleted account: goes to the restore page', async () => {
    await render();
    fixture.componentRef.setInput('returnTo', '/games/7');
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    type('code', 'some-code');
    type('nickname', 'Tester_1');
    await submit();
    http
      .expectOne('/api/auth/dev-login/code?returnTo=%2Fgames%2F7')
      .flush(
        { error: { code: 'ACCOUNT_DELETED', details: { restore: true } } },
        { status: 409, statusText: 'x' },
      );
    await fixture.whenStable();
    expect(navigate).toHaveBeenCalledWith('/account/restore?returnTo=%2Fgames%2F7');
  });

  it('a failing probe (5xx) does not hide the form', async () => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        provideTranslateService(),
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
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(DevCodeLogin);
    fixture.detectChanges();
    http.expectOne(STATUS).flush('x', { status: 500, statusText: 'x' });
    await fixture.whenStable();
    fixture.detectChanges();
    el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('form')).not.toBeNull();
  });

  it('a 404 on submit (switched off meanwhile) swaps the form for the disabled note', async () => {
    await render();
    type('code', 'x');
    type('nickname', 'Tester_1');
    await submit();
    await fail(404, 'NOT_FOUND');
    expect(el.querySelector('form')).toBeNull();
    expect(el.textContent).toContain('login.devCode.disabled');
  });

  it('renders code (password) and nick fields with labels', async () => {
    await render();
    expect(el.querySelector('input[formControlName="code"]')!.getAttribute('type')).toBe(
      'password',
    );
    expect(el.querySelector('input[formControlName="nickname"]')).not.toBeNull();
    expect(el.querySelectorAll('mat-label').length).toBe(2);
  });

  it('does not send an invalid form: required and nick format errors', async () => {
    await render();
    await submit();
    expect(el.querySelectorAll('mat-error').length).toBe(2);
    type('code', 'secret');
    type('nickname', 'a b');
    await submit();
    expect(el.textContent).toContain('profile.errors.NICKNAME_FORMAT');
  });

  it('sends code and trimmed nick, signs in and navigates', async () => {
    await render();
    const nav = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    const setMe = vi.spyOn(TestBed.inject(AuthStore), 'setMe');
    type('code', 'secret-code');
    type('nickname', ' Tester_1 ');
    await submit();
    const req = http.expectOne('/api/auth/dev-login/code');
    expect(req.request.body).toEqual({ code: 'secret-code', nickname: 'Tester_1' });
    req.flush({ user: { id: 1, status: 'active' } });
    await fixture.whenStable();
    expect(setMe).toHaveBeenCalled();
    expect(nav).toHaveBeenCalledWith('/');
  });

  it('a new (pending) user completes the profile first and keeps returnTo', async () => {
    await render();
    fixture.componentRef.setInput('returnTo', '/games/7');
    const nav = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    type('code', 'x');
    type('nickname', 'Tester_1');
    await submit();
    http
      .expectOne('/api/auth/dev-login/code?returnTo=%2Fgames%2F7')
      .flush({ user: { id: 1, status: 'pending' } });
    await fixture.whenStable();
    expect(nav).toHaveBeenCalledWith('/complete-profile?returnTo=%2Fgames%2F7');
  });

  it.each([
    [403, 'FORBIDDEN', 'login.devCode.errors.FORBIDDEN'],
    [429, 'RATE_LIMITED', 'login.devCode.errors.RATE_LIMITED'],
    [409, 'NICKNAME_TAKEN', 'login.devCode.errors.NICKNAME_TAKEN'],
    [400, 'VALIDATION', 'login.devCode.errors.VALIDATION'],
    [500, 'INTERNAL', 'errors.INTERNAL'],
  ])('%i %s shows %s in an alert', async (status, code, key) => {
    await render();
    type('code', 'x');
    type('nickname', 'Tester_1');
    await submit();
    await fail(status, code);
    expect(el.querySelector('[role="alert"]')!.textContent).toContain(key);
  });

  it('banned account shows the appeal notice', async () => {
    await render();
    type('code', 'x');
    type('nickname', 'Tester_1');
    await submit();
    http
      .expectOne('/api/auth/dev-login/code')
      .flush(
        { error: { code: 'ACCOUNT_BANNED', details: { appealToken: 't', appealSent: false } } },
        { status: 403, statusText: 'x' },
      );
    await fixture.whenStable();
    fixture.detectChanges();
    expect(el.querySelector('nri-banned-notice')).not.toBeNull();
  });
});

describe('dev-code-login route', () => {
  it('is mounted in app routes only in the beta mode (tests build as local: absent)', () => {
    const route = routes.find((r) => r.path === 'login/dev');
    expect(route !== undefined).toBe(devLoginMode === 'beta');
    expect(routes.some((r) => r.path === 'login')).toBe(true);
    if (route) {
      expect(route.data?.['noindex']).toBe(true);
      expect(route.canActivate?.length).toBe(1);
    }
  });
});
