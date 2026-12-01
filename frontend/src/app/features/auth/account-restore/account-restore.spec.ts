import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideLocationMocks } from '@angular/common/testing';
import { Router, provideRouter, withComponentInputBinding } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { MatDialog } from '@angular/material/dialog';
import { provideTranslateService } from '@ngx-translate/core';
import { Subject, of } from 'rxjs';
import type { MeDto } from '@nri/shared';
import { AccountRestore, RESTORE_RECHECK_MS } from './account-restore';
import { AuthStore } from '../../../core/auth/auth.store';
import { SocketService } from '../../../core/realtime/socket.service';
import { routes } from '../../../app.routes';

const me = {
  id: 7,
  publicId: 'abcdefghjk',
  nickname: 'Gandalf',
  status: 'active',
  role: 'user',
} as MeDto;
const account = {
  nickname: 'Gandalf',
  deletedAt: '2026-11-28T10:00:00.000Z',
  eraseAt: '2029-11-27T10:00:00.000Z',
};

const URL = '/api/auth/restore';

describe('AccountRestore', () => {
  let harness: RouterTestingHarness;
  let http: HttpTestingController;
  let confirmed: boolean;
  let open: ReturnType<typeof vi.fn>;

  const el = () => harness.routeNativeElement!;
  const q = <T extends HTMLElement = HTMLElement>(s: string) => el().querySelector<T>(s);
  const settle = async () => {
    for (let i = 0; i < 4; i++) {
      await new Promise((r) => setTimeout(r));
      harness.detectChanges();
    }
  };
  const click = async (s: string) => {
    q<HTMLButtonElement>(s)!.click();
    await settle();
  };
  const reply = async (
    method: string,
    url: string,
    status: number,
    body: object | null = { error: { code: 'NOT_FOUND' } },
  ) => {
    const req = http.expectOne((r) => r.method === method && r.url === url);
    if (status < 300) req.flush(body, { status, statusText: 'OK' });
    else req.flush(body, { status, statusText: 'x' });
    await settle();
  };
  const url = () => TestBed.inject(Router).url;

  async function start(path = '/account/restore?returnTo=%2Fgames%2F7', user?: MeDto) {
    confirmed = true;
    open = vi.fn(() => ({ afterClosed: () => of(confirmed) }));
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideLocationMocks(),
        provideRouter(
          [
            { path: 'account/restore', component: AccountRestore },
            { path: '**', children: [] },
          ],
          withComponentInputBinding(),
        ),
        provideTranslateService(),
        { provide: RESTORE_RECHECK_MS, useValue: 1 },
        { provide: MatDialog, useValue: { open } },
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
    TestBed.inject(AuthStore).setMe(user ?? null);
    harness = await RouterTestingHarness.create();
    document.body.appendChild(harness.fixture.nativeElement as HTMLElement);
    await harness.navigateByUrl(path, AccountRestore);
  }
  const ready = async (body: object = account) => {
    await start();
    expect(q('.loading [role="status"]')).not.toBeNull();
    await reply('GET', URL, 200, body);
  };

  afterEach(() => {
    // «Мої дані» екрана блокування — власний тест.
    http.match('/api/appeals/data');
    http.verify();
    (harness.fixture.nativeElement as HTMLElement).remove();
  });

  it('уже ввійшли як інша людина: попередження, що вхід буде замінено', async () => {
    await start('/account/restore', { ...me, id: 1, nickname: 'Saruman' });
    await reply('GET', URL, 200, account);
    expect(q('.ready .replaces')!.textContent).toContain('accountRestore.replaces');
    await click('button.confirm');
    await reply('POST', URL, 200, { user: me, returnTo: '/', nicknameChanged: false });
    expect(TestBed.inject(AuthStore).me()!.id).toBe(7);
  });

  it('маршрут без guard-ів і поза індексом', () => {
    // harness потрібен лише для afterEach
    return ready().then(() => {
      const route = routes.find((r) => r.path === 'account/restore')!;
      expect(route.canActivate).toBeUndefined();
      expect(route.data).toEqual({ noindex: true });
    });
  });

  it('показує нік і дату; відновлення створює сесію й веде за returnTo з дозволу', async () => {
    await ready();
    expect(q('.nickname')!.textContent).toBe('Gandalf');
    // Відкриття сторінки фокус не пересуває.
    expect(document.activeElement).toBe(document.body);
    expect(q('time')!.getAttribute('datetime')).toBe(account.deletedAt);
    const erase = el().querySelectorAll('time')[1]!;
    expect(erase.getAttribute('datetime')).toBe(account.eraseAt);
    expect(erase.textContent).toContain('2029');
    expect(q('.no-nickname')).toBeNull();
    expect(q('.replaces')).toBeNull();
    await click('button.confirm');
    await reply('POST', URL, 200, { user: me, returnTo: '/calendar', nicknameChanged: false });
    expect(TestBed.inject(AuthStore).me()).toEqual(me);
    expect(url()).toBe('/calendar');
  });

  it.each(['/account/restore', '/account/restore?returnTo=%2F%2Fevil.com', '//evil.com', '/login'])(
    'returnTo %s не зациклює й не веде назовні',
    async (returnTo) => {
      await ready();
      await click('button.confirm');
      await reply('POST', URL, 200, { user: me, returnTo, nicknameChanged: false });
      expect(url()).toBe('/');
    },
  );

  it('нік змінився: повідомлення з новим ніком, посилання на налаштування, далі — returnTo', async () => {
    await ready({ ...account, nickname: null });
    expect(q('.no-nickname')).not.toBeNull();
    expect(q('.nickname')).toBeNull();
    await click('button.confirm');
    await reply('POST', URL, 200, {
      user: { ...me, nickname: 'Hero_1' },
      returnTo: '/games/7',
      nicknameChanged: true,
    });
    expect(url()).toContain('/account/restore');
    expect(q('.renamed a.settings')!.getAttribute('href')).toBe('/account');
    expect(document.activeElement).toBe(q('h1'));
    await click('.renamed .continue');
    expect(url()).toBe('/games/7');
  });

  it('подвійне натискання — один запит; кнопки вимкнено, доки він триває', async () => {
    await ready();
    const button = q<HTMLButtonElement>('button.confirm')!;
    button.click();
    button.click();
    await settle();
    for (const s of ['button.confirm', 'button.cancel', 'button.erase-button'])
      expect(q<HTMLButtonElement>(s)!.disabled).toBe(true);
    await reply('POST', URL, 200, { user: me, returnTo: '/', nicknameChanged: false });
  });

  it('404 після відновлення в іншій вкладці: сесія вже є — як успіх, а не «дозволу немає»', async () => {
    await ready();
    await click('button.confirm');
    await reply('POST', URL, 404);
    await reply('GET', '/api/me', 200, me);
    expect(TestBed.inject(AuthStore).me()).toEqual(me);
    expect(url()).toBe('/games/7');
  });

  it('404 раніше за куку переможця: сесія знаходиться з другої спроби; новий нік пояснено', async () => {
    await ready();
    await click('button.confirm');
    await reply('POST', URL, 404);
    await reply('GET', '/api/me', 401, { error: { code: 'UNAUTHENTICATED' } });
    await reply('GET', '/api/me', 200, { ...me, nickname: 'Gandalf_1' });
    expect(q('.renamed')).not.toBeNull();
  });

  it('дозвіл минув: пояснення й «Увійти» зі збереженим returnTo', async () => {
    await ready();
    await click('button.confirm');
    await reply('POST', URL, 404);
    await reply('GET', '/api/me', 401, {});
    await reply('GET', '/api/me', 401, {});
    expect(q('.none a.login')!.getAttribute('href')).toBe('/login?returnTo=%2Fgames%2F7');
    expect(document.activeElement).toBe(q('h1'));
  });

  it('немає дозволу одразу: GET 404 — без переадресації на вхід', async () => {
    await start('/account/restore');
    await reply('GET', URL, 404);
    await reply('GET', '/api/me', 401, {});
    expect(url()).toBe('/account/restore');
    expect(q('.none a.login')!.getAttribute('href')).toBe('/login');
  });

  it('уже ввійшли в інший акаунт і дозволу немає: не «відновлено», а пояснення без «Увійти»', async () => {
    await start('/account/restore', { ...me, id: 1 });
    await reply('GET', URL, 404);
    await reply('GET', '/api/me', 200, { ...me, id: 1 });
    expect(q('.none a.login')).toBeNull();
    expect(q('.none')!.textContent).toContain('accountRestore.none.signedIn');
  });

  it('сервер недоступний: помилка й повтор', async () => {
    await start();
    await reply('GET', URL, 500, {});
    expect(q('.failed [role="alert"]')!.textContent).toContain('errors.INTERNAL');
    await click('button.retry');
    await reply('GET', URL, 200, account);
    expect(q('.ready')).not.toBeNull();
  });

  it('тимчасова помилка відновлення лишає сторінку; 409 за нік — «спробуйте ще раз»', async () => {
    await ready();
    await click('button.confirm');
    await reply('POST', URL, 409, { error: { code: 'NICKNAME_TAKEN' } });
    expect(q('.ready [role="alert"]')!.textContent).toContain('accountRestore.tryAgain');
    await click('button.confirm');
    expect(q('[role="alert"]')).toBeNull();
    await reply('POST', URL, 429, { error: { code: 'RATE_LIMITED' } });
    expect(q('.ready [role="alert"]')!.textContent).toContain('errors.RATE_LIMITED');
  });

  it('бан між дозволом і відновленням: форма апеляції', async () => {
    await ready();
    await click('button.confirm');
    await reply('POST', URL, 403, {
      error: { code: 'ACCOUNT_BANNED', details: { appealToken: 'x', appealSent: false } },
    });
    expect(q('nri-banned-notice form')).not.toBeNull();
  });

  it('«Скасувати» гасить дозвіл і веде на головну; якщо не вдалося — лишає помилку', async () => {
    await ready();
    await click('button.cancel');
    await reply('DELETE', URL, 500, {});
    expect(q('.ready [role="alert"]')).not.toBeNull();
    await click('button.cancel');
    await reply('DELETE', URL, 204, null);
    expect(url()).toBe('/');
  });

  it('«Стерти назавжди» — лише після підтвердження в діалозі з ніком', async () => {
    await ready();
    confirmed = false;
    await click('button.erase-button');
    expect(open.mock.calls[0]![1]).toMatchObject({
      data: { nickname: 'Gandalf', alreadyDeleted: true, staff: false },
    });
    http.expectNone(`${URL}/erase`);
    confirmed = true;
    await click('button.erase-button');
    await reply('POST', `${URL}/erase`, 204, null);
    expect(q('.erased')).not.toBeNull();
    expect(TestBed.inject(AuthStore).me()).toBeNull();
  });

  it('стирання, коли акаунт відновили в іншій вкладці: не вдаємо успіх', async () => {
    await ready();
    await click('button.erase-button');
    await reply('POST', `${URL}/erase`, 404);
    await reply('GET', '/api/me', 200, me);
    expect(q('.erased')).toBeNull();
    expect(q('.none')!.textContent).toContain('accountRestore.none.signedIn');
  });
});
