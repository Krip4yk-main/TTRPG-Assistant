import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { provideTranslateService } from '@ngx-translate/core';
import { LEGAL_DOCS, type MeDto } from '@nri/shared';
import { Subject } from 'rxjs';
import { AuthStore } from '../../../core/auth/auth.store';
import { SocketService } from '../../../core/realtime/socket.service';
import { LegalBanner } from './legal-banner';

const me = (over: Partial<MeDto> = {}) =>
  ({ publicId: 'p1', status: 'active', legalPending: [], ...over }) as unknown as MeDto;

describe('LegalBanner', () => {
  let fixture: ComponentFixture<LegalBanner>;
  let http: HttpTestingController;
  const el = () => fixture.nativeElement as HTMLElement;
  const shown = () => el().querySelector('.banner:not(.update)') !== null;
  const update = () => el().querySelector('.banner.update');
  const text = () => el().querySelector('.text')!.textContent!.trim();
  const settle = async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    // Обіцянки після відповіді Angular не чекає.
    await new Promise((r) => setTimeout(r));
    fixture.detectChanges();
  };
  /** Чекає чанка з редакціями. */
  const request = () => vi.waitFor(() => http.expectOne('/api/me/legal'));
  const click = async (cls: string) => {
    el().querySelector<HTMLButtonElement>(`button.${cls}`)!.click();
    await settle();
  };

  /** Нова «сторінка»: стан застосунку з нуля, сховище вкладки — те саме. */
  async function load(user: MeDto | null | undefined) {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([{ path: '**', children: [] }]),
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
    if (user !== undefined) TestBed.inject(AuthStore).setMe(user);
    fixture = TestBed.createComponent(LegalBanner);
    await settle();
  }

  beforeEach(() => localStorage.clear());
  afterEach(() => {
    http.verify();
    localStorage.clear();
  });

  it('доки сесія невідома — нічого', async () => {
    await load(undefined);
    expect(shown()).toBe(false);
  });

  it('віддає свою висоту липким панелям сторінок і прибирає її за собою', async () => {
    const observed: Element[] = [];
    let measure = () => {};
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: () => void) {
          measure = cb;
        }
        observe = (e: Element) => observed.push(e);
        disconnect = () => {};
      },
    );
    try {
      await load(null);
      const height = () => document.documentElement.style.getPropertyValue('--nri-notice-height');
      expect(observed).toContain(el());
      Object.defineProperty(el(), 'offsetHeight', { value: 50 });
      measure();
      expect(height()).toBe('50px');
      fixture.destroy();
      expect(height()).toBe('');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('гість: «Зрозуміло» ховає до нового відкриття сайту; переходи не повертають', async () => {
    await load(null);
    expect(text()).toContain('legal.banner.info');
    expect([...el().querySelectorAll('.text a')].map((a) => a.getAttribute('href'))).toEqual([
      '/terms',
      '/privacy',
    ]);
    await click('dismiss');
    expect(shown()).toBe(false);
    await TestBed.inject(Router).navigateByUrl('/about');
    await settle();
    expect(shown()).toBe(false);
    await load(null);
    expect(shown()).toBe(true);
  });

  it('користувач: раз на сесію; інша людина в тій самій вкладці — своя', async () => {
    await load(me());
    expect(text()).toContain('legal.banner.info');
    await click('dismiss');
    expect(shown()).toBe(false);
    await load(me());
    expect(shown()).toBe(false);
    await load(me({ publicId: 'p2' }));
    expect(shown()).toBe(true);
    localStorage.clear();
    await load(me());
    expect(shown()).toBe(true);
  });

  it('користувач: закрите діє в усіх вкладках до виходу; наступний вхід нагадає знову', async () => {
    await load(me());
    await click('dismiss');
    // Нова вкладка — те саме сховище.
    await load(me());
    expect(shown()).toBe(false);
    TestBed.inject(AuthStore).setMe(null);
    await settle();
    expect(localStorage.getItem('nri.legal')).toBeNull();
    await load(me());
    expect(shown()).toBe(true);
  });

  it('закрили в іншій вкладці — ховається й тут', async () => {
    await load(me());
    expect(shown()).toBe(true);
    localStorage.setItem('nri.legal', 'p1');
    window.dispatchEvent(new StorageEvent('storage', { key: 'nri.legal' }));
    await settle();
    expect(shown()).toBe(false);
  });

  it('стан сесії невідомий (бекенд недоступний) — закрите не забувається', async () => {
    localStorage.setItem('nri.legal', 'p1');
    await load(undefined);
    expect(localStorage.getItem('nri.legal')).toBe('p1');
  });

  it('старий бекенд (без legalPending) — просто нагадування', async () => {
    await load(me({ legalPending: undefined }));
    expect(text()).toContain('legal.banner.info');
  });

  it('плашка про оновлення — лише після плашки про умови, із посиланням; закривається окремо', async () => {
    await load(me());
    expect(shown()).toBe(true);
    expect(update()).toBeNull();
    await click('dismiss');
    expect(shown()).toBe(false);
    expect(update()!.querySelector('a')!.getAttribute('href')).toBe('/updates');
    expect(el().classList).not.toContain('empty');
    await click('dismiss');
    expect(update()).toBeNull();
    expect(el().classList).toContain('empty');
    await load(me());
    expect(update()).toBeNull();
  });

  it('реєстрація ще триває — немає', async () => {
    await load(me({ status: 'pending', legalPending: ['terms', 'privacy'] }));
    expect(shown()).toBe(false);
  });

  it.each(['/privacy', '/terms', '/terms#rules', '/privacy?x=1'])('%s — немає', async (url) => {
    await load(null);
    await TestBed.inject(Router).navigateByUrl(url);
    await settle();
    expect(shown()).toBe(false);
    await TestBed.inject(Router).navigateByUrl('/privacyx');
    await settle();
    expect(shown()).toBe(true);
  });

  it('«Пізніше»: сховано до кінця сесії; нова неприйнята редакція — знову', async () => {
    await load(me({ legalPending: ['privacy'] }));
    expect(text()).toContain('legal.banner.accept.privacy');
    await click('dismiss');
    await load(me({ legalPending: ['privacy'] }));
    expect(shown()).toBe(false);
    await load(me({ legalPending: ['terms', 'privacy'] }));
    expect(text()).toContain('legal.banner.accept.both');
  });

  it('нагадування закрито — прохання прийняти однаково показується', async () => {
    await load(null);
    await click('dismiss');
    TestBed.inject(AuthStore).setMe(me({ legalPending: ['terms'] }));
    await settle();
    expect(text()).toContain('legal.banner.accept.terms');
  });

  it('«Приймаю» надсилає чинні редакції по черзі й більше не питає', async () => {
    await load(me({ legalPending: ['terms', 'privacy'] }));
    await click('accept');
    const first = await request();
    expect(first.request.body).toEqual({ doc: 'terms', version: LEGAL_DOCS.terms });
    first.flush(me({ legalPending: ['privacy'] }));
    await settle();
    const second = await request();
    expect(second.request.body).toEqual({ doc: 'privacy', version: LEGAL_DOCS.privacy });
    second.flush(me());
    await settle();
    expect(shown()).toBe(false);
    await load(me());
    expect(shown()).toBe(false);
  });

  it('лише політика — «Ознайомлено»; умови — «Приймаю»', async () => {
    await load(me({ legalPending: ['privacy'] }));
    expect(el().querySelector('button.accept')!.textContent).toContain('legal.banner.readButton');
    TestBed.inject(AuthStore).setMe(me({ legalPending: ['terms'] }));
    await settle();
    expect(el().querySelector('button.accept')!.textContent).toContain('legal.banner.acceptButton');
  });

  it('друге прийняття не вдалося: перше збережено, повтор надсилає лише решту', async () => {
    await load(me({ legalPending: ['terms', 'privacy'] }));
    await click('accept');
    (await request()).flush(me({ legalPending: ['privacy'] }));
    (await request()).flush(null, { status: 500, statusText: 'X' });
    await settle();
    expect(text()).toContain('legal.banner.accept.privacy');
    expect(el().querySelector('[role=alert]')!.textContent).toContain('legal.banner.failed');
    await click('accept');
    const retry = await request();
    expect(retry.request.body.doc).toBe('privacy');
    retry.flush(me());
    await settle();
    expect(shown()).toBe(false);
  });

  it.each([
    [400, 'VALIDATION', 'legal.banner.outdated'],
    [500, 'UNKNOWN', 'legal.banner.failed'],
    [404, 'NOT_FOUND', 'legal.banner.failed'],
  ])('помилка %i — плашка лишається з поясненням', async (status, code, key) => {
    await load(me({ legalPending: ['terms'] }));
    await click('accept');
    (await request()).flush({ error: { code } }, { status, statusText: 'X' });
    await settle();
    expect(shown()).toBe(true);
    expect(el().querySelector('[role=alert]')!.textContent).toContain(key);
    expect(el().querySelector<HTMLButtonElement>('button.accept')!.disabled).toBe(false);
  });
});
