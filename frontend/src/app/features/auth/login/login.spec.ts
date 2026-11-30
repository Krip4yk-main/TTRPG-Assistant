import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Location } from '@angular/common';
import { SpyLocation, provideLocationMocks } from '@angular/common/testing';
import { Router, provideRouter, withComponentInputBinding } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { provideTranslateService } from '@ngx-translate/core';
import { Subject } from 'rxjs';
import { DEV_LOGIN_MODE, Login } from './login';
import type { DevLoginMode } from '../../../../environments/runtime-config';
import { SocketService } from '../../../core/realtime/socket.service';
import { AuthStore } from '../../../core/auth/auth.store';
import { PublicConfigStore } from '../../../core/config/public-config.store';

describe('Login — banned account', () => {
  let harness: RouterTestingHarness;
  let http: HttpTestingController;
  let location: SpyLocation;

  const settle = async () => {
    harness.detectChanges();
    await harness.fixture.whenStable();
    harness.detectChanges();
  };
  const el = () => harness.routeNativeElement!;

  async function open(url: string, before?: () => void): Promise<Login> {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideLocationMocks(),
        provideRouter(
          [
            { path: 'login', component: Login },
            { path: '**', children: [] },
          ],
          withComponentInputBinding(),
        ),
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
    location = TestBed.inject(Location) as SpyLocation;
    before?.();
    harness = await RouterTestingHarness.create();
    document.body.appendChild(harness.fixture.nativeElement as HTMLElement);
    const login = await harness.navigateByUrl(url, Login);
    await settle();
    return login;
  }

  afterEach(() => {
    // «Мої дані» екрана блокування — власний тест.
    http.match('/api/appeals/data');
    http.verify();
    (harness.fixture.nativeElement as HTMLElement).remove();
  });

  it('takes the OAuth appeal token from the query and replaces the URL without a history entry', async () => {
    await open('/login?error=ACCOUNT_BANNED&appeal=tok-xyz&returnTo=%2Fcalendar');
    const router = TestBed.inject(Router);
    expect(router.url).toBe('/login?returnTo=%2Fcalendar');
    expect(location.path()).not.toContain('tok-xyz');
    // Останній запис історії замінено (`replace:`), а не додано новий.
    expect(location.urlChanges.at(-1)).toBe('replace: /login?returnTo=%2Fcalendar');

    expect(el().querySelector('nri-banned-notice h1')!.textContent).toContain('banned.title');
    expect(el().querySelector<HTMLElement>('.nri-card[hidden]')).not.toBeNull();
    expect(el().querySelector('[role="alert"]')).toBeNull();

    el().querySelector<HTMLTextAreaElement>('textarea.message')!.value = 'Прошу переглянути';
    el().querySelector('textarea.message')!.dispatchEvent(new Event('input'));
    await settle();
    el().querySelector<HTMLButtonElement>('button.send')!.click();
    await settle();
    const req = http.expectOne('/api/appeals');
    expect(req.request.body).toEqual({ appealToken: 'tok-xyz', message: 'Прошу переглянути' });
    req.flush({ id: 1 }, { status: 201, statusText: 'Created' });
    await settle();
    expect(el().querySelector('.state-title')!.textContent).toContain('banned.sent.title');
  });

  describe('returnTo after an OAuth error (PROD-11)', () => {
    /** Помилка Google, далі — вхід віджетом Telegram. */
    async function telegramAfterGoogleError(
      returnTo: string,
      status: 'active' | 'pending',
    ): Promise<string> {
      const login = await open(
        `/login?error=OAUTH_CANCELLED&returnTo=${encodeURIComponent(returnTo)}`,
      );
      expect(el().querySelector('[role="alert"]')!.textContent).toContain('errors.OAUTH_CANCELLED');
      const done = (
        login as unknown as { onTelegramAuth(u: unknown): Promise<void> }
      ).onTelegramAuth({
        id: 1,
      });
      http
        .expectOne((r) => r.urlWithParams.split('?')[0] === '/api/auth/telegram')
        .flush({ user: { id: 1, status } });
      await done;
      return TestBed.inject(Router).url;
    }

    it('switching to Telegram: an active user goes to returnTo', async () => {
      expect(await telegramAfterGoogleError('/games/7?a=1', 'active')).toBe('/games/7?a=1');
    });

    it('switching to Telegram: a new user keeps returnTo through complete-profile', async () => {
      expect(await telegramAfterGoogleError('/games/7', 'pending')).toBe(
        '/complete-profile?returnTo=%2Fgames%2F7',
      );
    });

    it.each(['//evil.com', '/\\evil.com', '/%5Cevil.com', 'https://evil.com'])(
      'unsafe returnTo %s leads home',
      async (rt) => {
        expect(await telegramAfterGoogleError(rt, 'active')).toBe('/');
        (harness.fixture.nativeElement as HTMLElement).remove();
        TestBed.resetTestingModule();
        expect(await telegramAfterGoogleError(rt, 'pending')).toBe('/complete-profile');
      },
    );

    it('a retry with Google or Discord starts with the same returnTo', async () => {
      const login = await open('/login?error=OAUTH_CANCELLED&returnTo=%2Fgames%2F7');
      const c = login as unknown as { googleUrl(): string; discordUrl(): string };
      expect(c.googleUrl()).toBe('/api/auth/google/start?mode=login&returnTo=%2Fgames%2F7');
      expect(c.discordUrl()).toBe('/api/auth/discord/start?mode=login&returnTo=%2Fgames%2F7');
    });
  });

  describe('deleted account (Plan 31)', () => {
    const deleted = { error: { code: 'ACCOUNT_DELETED', details: { restore: true } } };
    const conflict = { status: 409, statusText: 'Conflict' };

    it('Telegram: returnTo goes to the backend and to the restore page', async () => {
      const login = await open('/login?returnTo=%2Fgames%2F7');
      const done = (
        login as unknown as { onTelegramAuth(u: unknown): Promise<void> }
      ).onTelegramAuth({ id: 1 });
      http.expectOne('/api/auth/telegram?returnTo=%2Fgames%2F7').flush(deleted, conflict);
      await done;
      expect(TestBed.inject(Router).url).toBe('/account/restore?returnTo=%2Fgames%2F7');
      expect(TestBed.inject(AuthStore).me()).toBeNull();
    });

    it('dev login: without returnTo — plain requests and URL', async () => {
      const login = await open('/login');
      const c = login as unknown as {
        devForm: { setValue(v: { nickname: string; ownerKey: string }): void };
        devLogin(): Promise<void>;
      };
      c.devForm.setValue({ nickname: 'Bilbo', ownerKey: '' });
      const done = c.devLogin();
      http.expectOne('/api/auth/dev-login').flush(deleted, conflict);
      await done;
      expect(TestBed.inject(Router).url).toBe('/account/restore');
    });

    it('the notice after deleting or erasing; unknown ones are ignored, an error replaces it', async () => {
      await open('/login?notice=accountDeleted');
      expect(el().querySelector('[role="status"]')!.textContent).toContain(
        'login.notices.accountDeleted',
      );
      await harness.navigateByUrl('/login?notice=accountErased');
      await settle();
      expect(el().textContent).toContain('login.notices.accountErased');
      await harness.navigateByUrl('/login?notice=evil');
      await settle();
      expect(el().querySelector('.nri-notice')).toBeNull();
      await harness.navigateByUrl('/login?notice=accountErased&error=OAUTH_CANCELLED');
      await settle();
      expect(el().querySelector('.nri-notice')).toBeNull();
    });
  });

  it('a stray appeal param is removed even without the banned error', async () => {
    await open('/login?appeal=tok-xyz');
    expect(TestBed.inject(Router).url).toBe('/login');
    expect(el().querySelector('nri-banned-notice')).toBeNull();
  });

  it('dev/telegram login: ACCOUNT_BANNED with details shows the notice (appealSent respected)', async () => {
    const login = await open('/login');
    const c = login as unknown as {
      devForm: { setValue(v: { nickname: string; ownerKey: string }): void };
      devLogin(): Promise<void>;
    };
    c.devForm.setValue({ nickname: 'Bilbo', ownerKey: '' });
    const done = c.devLogin();
    http
      .expectOne('/api/auth/dev-login')
      .flush(
        { error: { code: 'ACCOUNT_BANNED', details: { appealToken: 'tok-2', appealSent: true } } },
        { status: 403, statusText: 'Forbidden' },
      );
    await done;
    await settle();
    expect(el().querySelector('nri-banned-notice')).not.toBeNull();
    expect(el().querySelector('.state-title')!.textContent).toContain('banned.sent.title');
    expect(el().querySelector('nri-banned-notice form')).toBeNull();
  });

  it('back from the expired state returns to the login card', async () => {
    await open('/login?error=ACCOUNT_BANNED&appeal=tok-old');
    el().querySelector<HTMLTextAreaElement>('textarea.message')!.value = 'Текст';
    el().querySelector('textarea.message')!.dispatchEvent(new Event('input'));
    await settle();
    el().querySelector<HTMLButtonElement>('button.send')!.click();
    await settle();
    http
      .expectOne('/api/appeals')
      .flush({ error: { code: 'UNAUTHENTICATED' } }, { status: 401, statusText: 'x' });
    await settle();
    expect(el().querySelector('.state-title')!.textContent).toContain('banned.expired.title');
    el().querySelector<HTMLButtonElement>('button.back')!.click();
    await settle();
    expect(el().querySelector('nri-banned-notice')).toBeNull();
    expect(el().querySelector('.nri-card[hidden]')).toBeNull();
    expect(document.activeElement).toBe(el().querySelector('.nri-card h1'));
  });

  it('OAuth `sent=1` shows the sent state; sent is removed from the URL too', async () => {
    await open('/login?error=ACCOUNT_BANNED&appeal=tok-s&sent=1');
    expect(TestBed.inject(Router).url).toBe('/login');
    expect(location.urlChanges.at(-1)).toBe('replace: /login');
    expect(el().querySelector('.state-title')!.textContent).toContain('banned.sent.title');
    expect(el().querySelector('nri-banned-notice form')).toBeNull();
  });

  it('OAuth `appealStatus` shows the appeal decision; it is removed from the URL too', async () => {
    await open('/login?error=ACCOUNT_BANNED&appeal=tok-s&sent=1&appealStatus=rejected');
    expect(TestBed.inject(Router).url).toBe('/login');
    const line = el().querySelector('nri-banned-notice .appeal-status')!;
    expect(line.getAttribute('data-status')).toBe('rejected');
    expect(line.textContent).toContain('banned.status.rejected');
  });

  it('ACCOUNT_BANNED details with appealStatus show the decision on the ban screen', async () => {
    await open('/login', () =>
      TestBed.inject(AuthStore).accountBanned({
        appealToken: 'tok-a',
        appealSent: true,
        appealStatus: 'accepted',
      }),
    );
    expect(el().querySelector('nri-banned-notice .appeal-status')!.textContent).toContain(
      'banned.status.accepted',
    );
  });

  it('mid-session ban: takes the in-memory appeal details and clears the error from the URL', async () => {
    await open('/login?error=ACCOUNT_BANNED&returnTo=%2Fcalendar', () =>
      TestBed.inject(AuthStore).accountBanned({ appealToken: 'tok-m', appealSent: false }),
    );
    const auth = TestBed.inject(AuthStore);
    expect(auth.pendingBan()).toBeNull();
    expect(TestBed.inject(Router).url).toBe('/login?returnTo=%2Fcalendar');
    expect(el().querySelector('nri-banned-notice h1')).not.toBeNull();
    el().querySelector<HTMLTextAreaElement>('textarea.message')!.value = 'Чому?';
    el().querySelector('textarea.message')!.dispatchEvent(new Event('input'));
    await settle();
    el().querySelector<HTMLButtonElement>('button.send')!.click();
    await settle();
    const req = http.expectOne('/api/appeals');
    expect(req.request.body).toEqual({ appealToken: 'tok-m', message: 'Чому?' });
    req.flush({ id: 1 }, { status: 201, statusText: 'Created' });
  });
});

describe('Login — providers from the public config', () => {
  async function render(
    flag: boolean,
    telegramBotUsername: string | null = null,
    telegramOidc?: boolean,
  ): Promise<HTMLElement> {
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
    const store = TestBed.inject(PublicConfigStore);
    const loading = store.ensureLoaded();
    TestBed.inject(HttpTestingController)
      .expectOne('/api/public-config')
      .flush({
        telegramBotUsername,
        providers: { telegram: telegramBotUsername !== null, google: false, discord: flag },
        ...(telegramOidc === undefined ? {} : { telegramOidc }),
      });
    await loading;
    const fixture = TestBed.createComponent(Login);
    fixture.componentRef.setInput('returnTo', '/calendar');
    fixture.detectChanges();
    await fixture.whenStable();
    return fixture.nativeElement as HTMLElement;
  }

  it('Telegram widget gets the bot name from the backend config', async () => {
    const el = await render(false, 'nri_test_bot');
    const script = el.querySelector<HTMLScriptElement>('.telegram script');
    expect(script?.dataset['telegramLogin']).toBe('nri_test_bot');
  });

  it('OpenID: own button with returnTo, no Telegram script', async () => {
    const el = await render(false, 'nri_test_bot', true);
    const button = el.querySelector<HTMLAnchorElement>('a.telegram-oidc')!;
    expect(button.getAttribute('href')).toBe(
      '/api/auth/telegram/start?mode=login&returnTo=%2Fcalendar',
    );
    expect(el.querySelector('.telegram')).toBeNull();
    expect(el.querySelector('script')).toBeNull();
  });

  it('OpenID off or unknown to the backend: the widget', async () => {
    const el = await render(false, 'nri_test_bot', false);
    expect(el.querySelector('a.telegram-oidc')).toBeNull();
    expect(el.querySelector('.telegram script')).not.toBeNull();
  });

  it('the widget closed without confirming shows an error; the hooks go with the page', async () => {
    const el = await render(false, 'nri_test_bot');
    const win = window as unknown as Record<string, (() => void) | undefined>;
    const script = el.querySelector<HTMLScriptElement>('.telegram script')!;
    expect(script.dataset['onunauth']).toBe('nriTelegramRefused()');
    win['nriTelegramRefused']!();
    await new Promise((r) => setTimeout(r));
    expect(el.querySelector('[role="alert"]')!.textContent).toContain(
      'errors.TELEGRAM_AUTH_INVALID',
    );
    TestBed.resetTestingModule();
    expect(win['nriTelegramRefused']).toBeUndefined();
  });

  it('nothing configured: no Telegram widget', async () => {
    const el = await render(false);
    expect(el.querySelector('.telegram')).toBeNull();
  });

  it('no Discord button while the flag is off', async () => {
    const el = await render(false);
    expect(el.querySelector('a.discord')).toBeNull();
  });

  it('with the flag on: a Discord button to the OAuth start that keeps returnTo', async () => {
    const el = await render(true);
    const link = el.querySelector<HTMLAnchorElement>('a.discord')!;
    expect(link.textContent).toContain('login.discord');
    expect(link.getAttribute('href')).toBe(
      '/api/auth/discord/start?mode=login&returnTo=%2Fcalendar',
    );
    expect(el.textContent).not.toContain('login.noProviders');
  });
});

describe('Login — public config failed to load', () => {
  it('shows an unavailable notice with retry instead of "no providers"; retry loads the providers', async () => {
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
    const http = TestBed.inject(HttpTestingController);
    const store = TestBed.inject(PublicConfigStore);
    const first = store.ensureLoaded();
    http.expectOne('/api/public-config').flush('x', { status: 500, statusText: 'x' });
    await first;
    const fixture = TestBed.createComponent(Login);
    fixture.detectChanges();
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    expect(el.textContent).toContain('login.unavailable');
    expect(el.textContent).not.toContain('login.noProviders');
    el.querySelector<HTMLButtonElement>('.providers button')!.click();
    http.expectOne('/api/public-config').flush({
      telegramBotUsername: null,
      providers: { telegram: false, google: true, discord: false },
    });
    await fixture.whenStable();
    fixture.detectChanges();
    expect(el.textContent).not.toContain('login.unavailable');
    expect(el.querySelector('a.google')).not.toBeNull();
  });
});

describe('Login — dev-login mode', () => {
  async function render(mode: DevLoginMode, url: string): Promise<HTMLElement> {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideLocationMocks(),
        // Як у app.config: інпути компонента прив'язані до адреси.
        provideRouter([{ path: 'login', component: Login }], withComponentInputBinding()),
        provideTranslateService(),
        { provide: DEV_LOGIN_MODE, useValue: mode },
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
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(url, Login);
    harness.detectChanges();
    await harness.fixture.whenStable();
    harness.detectChanges();
    return harness.routeNativeElement as HTMLElement;
  }

  it('local: the dev form is on /login', async () => {
    const el = await render('local', '/login');
    expect(el.querySelector('form.dev-login')).not.toBeNull();
  });

  it.each(['beta', 'off'] as const)(
    '%s: no dev form and no hint about it on /login, even with ?mode=local',
    async (m) => {
      for (const url of ['/login', '/login?mode=local']) {
        TestBed.resetTestingModule();
        const el = await render(m, url);
        expect(el.querySelector('form.dev-login')).toBeNull();
        expect(el.textContent).not.toContain('login.dev.');
        expect(el.querySelector('a[href*="login/dev"]')).toBeNull();
      }
    },
  );
});
