import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TranslateService, provideTranslateService } from '@ngx-translate/core';
import { MatDialog } from '@angular/material/dialog';
import { Subject, firstValueFrom } from 'rxjs';
import type { MeDto } from '@nri/shared';
import uk from '../../../assets/i18n/uk.json';
import { AuthStore } from '../../core/auth/auth.store';
import { SocketService } from '../../core/realtime/socket.service';
import { ThemeService } from '../../theming/theme.service';
import { runtimeConfig } from '../../../environments/runtime-config';
import { REPORT_NARROW_QUERY } from './report-visibility';
import { RESERVE_CLASS, TesterReport } from './tester-report';

const me: MeDto = {
  id: 1,
  publicId: 'tester0001',
  nickname: 'Тестер',
  avatarUrl: null,
  birthDate: '1990-01-01',
  role: 'user',
  status: 'active',
  timezone: 'Europe/Kyiv',
  locale: 'uk',
  uiTheme: 'neon-signs',
  availableThemes: ['neon-signs'],
  uiPrefs: { tearAnimation: true, sendAnimation: true },
  myLimits: [],
  defaultView: 'player',
  avatarSource: 'auto',
  customAvatarUrl: null,
  avatarOptions: [],
  identities: [],
};

describe('TesterReport', () => {
  let http: HttpTestingController;

  /** Керований медіазапит ширини. */
  function mockNarrow(matches: boolean) {
    const listeners = new Set<(e: MediaQueryListEvent) => void>();
    const real = window.matchMedia?.bind(window);
    vi.stubGlobal('matchMedia', (q: string) =>
      q === REPORT_NARROW_QUERY
        ? {
            matches,
            addEventListener: (_: string, l: (e: MediaQueryListEvent) => void) => listeners.add(l),
            removeEventListener: (_: string, l: (e: MediaQueryListEvent) => void) =>
              listeners.delete(l),
          }
        : (real?.(q) ?? { matches: false, addEventListener: vi.fn(), addListener: vi.fn() }),
    );
    return {
      set: (m: boolean) => listeners.forEach((l) => l({ matches: m } as MediaQueryListEvent)),
      count: () => listeners.size,
    };
  }

  async function create(
    env: string,
    user: MeDto | null = null,
    placement: 'floating' | 'footer' = 'floating',
  ) {
    await TestBed.configureTestingModule({
      imports: [TesterReport],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideTranslateService({ fallbackLang: 'uk' }),
        { provide: ThemeService, useValue: { theme: signal('neon-signs').asReadonly() } },
        {
          provide: SocketService,
          useValue: {
            connect: vi.fn(),
            disconnect: vi.fn(),
            on: () => new Subject(),
            connected$: new Subject(),
            sessionLost$: new Subject(),
          },
        },
      ],
    }).compileComponents();
    const translate = TestBed.inject(TranslateService);
    translate.setTranslation('uk', uk);
    translate.use('uk');
    if (user) TestBed.inject(AuthStore).setMe(user);
    http = TestBed.inject(HttpTestingController);
    const fixture = TestBed.createComponent(TesterReport);
    fixture.componentRef.setInput('deployEnv', env);
    fixture.componentRef.setInput('placement', placement);
    fixture.detectChanges();
    await fixture.whenStable();
    return fixture;
  }

  const overlay = () => document.querySelector('.cdk-overlay-container') as HTMLElement | null;
  const settle = async (fixture: { detectChanges(): void; whenStable(): Promise<unknown> }) => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };

  afterEach(() => {
    vi.unstubAllGlobals();
    overlay()?.replaceChildren();
  });

  it.each(['local', 'prod'])('%s: renders nothing for a guest', async (env) => {
    const el = (await create(env)).nativeElement as HTMLElement;
    expect(el.querySelector('button')).toBeNull();
  });

  it('reserves bottom space (class on <html>) only while the button is shown', async () => {
    const root = document.documentElement;
    const guest = await create('prod');
    expect(root.classList.contains(RESERVE_CLASS)).toBe(false);
    guest.destroy();
    TestBed.resetTestingModule();
    const dev = await create('dev');
    expect(root.classList.contains(RESERVE_CLASS)).toBe(true);
    dev.destroy();
    expect(root.classList.contains(RESERVE_CLASS)).toBe(false);
  });

  it('exactly one of the two placements renders the button, following the width', async () => {
    const media = mockNarrow(true);
    const root = document.documentElement;
    const floating = await create('prod', me);
    const footer = TestBed.createComponent(TesterReport);
    footer.componentRef.setInput('deployEnv', 'prod');
    footer.componentRef.setInput('placement', 'footer');
    const buttons = async () => {
      await settle(floating);
      await settle(footer);
      return [floating, footer].map(
        (f) => (f.nativeElement as HTMLElement).querySelectorAll('button.tester-report').length,
      );
    };
    // Вузько — лише в підвалі, з підписом; резерву під плаваючу кнопку немає.
    expect(await buttons()).toEqual([0, 1]);
    const button = (footer.nativeElement as HTMLElement).querySelector('button')!;
    expect(button.classList.contains('in-footer')).toBe(true);
    expect(button.querySelector('.label')!.textContent).toContain('Відгук');
    expect(root.classList.contains(RESERVE_CLASS)).toBe(false);
    // Ширше — лише плаваюча, з резервом; і назад.
    media.set(false);
    expect(await buttons()).toEqual([1, 0]);
    expect(root.classList.contains(RESERVE_CLASS)).toBe(true);
    media.set(true);
    expect(await buttons()).toEqual([0, 1]);
    expect(root.classList.contains(RESERVE_CLASS)).toBe(false);
    floating.destroy();
    footer.destroy();
    expect(media.count()).toBe(0);
  });

  it('focus returns to the button of the current width, even if it moved meanwhile', async () => {
    const media = mockNarrow(false);
    const floating = await create('prod', me);
    const footer = TestBed.createComponent(TesterReport);
    footer.componentRef.setInput('deployEnv', 'prod');
    footer.componentRef.setInput('placement', 'footer');
    document.body.append(floating.nativeElement, footer.nativeElement);
    const sync = async () => {
      await settle(floating);
      await settle(footer);
    };
    await sync();
    (floating.nativeElement as HTMLElement).querySelector('button')!.click();
    await sync();
    media.set(true);
    await sync();
    const ref = TestBed.inject(MatDialog).getDialogById('nri-tester-report-dialog')!;
    ref.close();
    await firstValueFrom(ref.afterClosed(), { defaultValue: undefined });
    await sync();
    expect(document.activeElement).toBe(
      (footer.nativeElement as HTMLElement).querySelector('button.tester-report'),
    );
    floating.destroy();
    footer.destroy();
  });

  it('narrow: the footer button follows the same visibility rules (guest only on dev)', async () => {
    mockNarrow(true);
    const prod = await create('prod', null, 'footer');
    expect((prod.nativeElement as HTMLElement).querySelector('button')).toBeNull();
    prod.destroy();
    TestBed.resetTestingModule();
    const dev = await create('dev', null, 'footer');
    expect((dev.nativeElement as HTMLElement).querySelector('button')!.textContent).toContain(
      'Повідомити',
    );
  });

  it.each(['local', 'prod'])('%s: logged in — neutral «Відгук» button and dialog', async (env) => {
    const fixture = await create(env, me);
    const button = (fixture.nativeElement as HTMLElement).querySelector(
      'button.tester-report',
    ) as HTMLButtonElement;
    expect(button.textContent).toContain('Відгук');
    expect(button.textContent).not.toContain('Повідомити');
    expect(button.getAttribute('aria-label')).toBe('Надіслати відгук');
    button.click();
    await settle(fixture);
    const dialog = overlay()!.querySelector('nri-tester-report-dialog') as HTMLElement;
    expect(dialog.querySelector('h2')!.textContent).toContain('Надіслати відгук');
    expect(dialog.querySelector('button.submit')!.textContent).toContain('Надіслати відгук');
    const textarea = dialog.querySelector<HTMLTextAreaElement>('textarea')!;
    textarea.value = 'Відгук';
    textarea.dispatchEvent(new Event('input'));
    dialog.querySelector<HTMLButtonElement>('button.submit')!.click();
    await settle(fixture);
    http
      .expectOne('/api/tester-reports')
      .flush({ error: { code: 'RATE_LIMITED' } }, { status: 429, statusText: 'Too Many' });
    await settle(fixture);
    expect(dialog.querySelector('[role="alert"]')?.textContent).toContain(
      'Можна надіслати 100 відгуків на годину. Спробуйте пізніше.',
    );
  });

  it('dev: a labelled button opens the dialog with the context shown', async () => {
    const fixture = await create('dev', me);
    const button = (fixture.nativeElement as HTMLElement).querySelector(
      'button.tester-report',
    ) as HTMLButtonElement;
    expect(button.textContent).toContain('Повідомити');
    expect(button.getAttribute('aria-label')).toBe('Повідомити про баг чи ідею');
    button.click();
    await settle(fixture);
    const dialog = overlay()!.querySelector('nri-tester-report-dialog') as HTMLElement;
    expect(dialog).not.toBeNull();
    const context = dialog.querySelector('.context')!.textContent!;
    expect(context).toContain('Додамо:');
    expect(context).toContain(location.pathname);
    expect(context).toContain('Неонові вивіски');
    expect(context).toContain(`${innerWidth}×${innerHeight}`);
    expect(context).toContain('tester0001');
    expect(context).toContain(`версію ${runtimeConfig.version}`);
    expect(
      [...dialog.querySelectorAll('mat-radio-button')].map((r) => r.textContent!.trim()),
    ).toEqual(['Баг', 'Ідея', 'Інше']);
  });

  it('dev: empty text is not sent; a report is sent with the context, then thanks', async () => {
    const fixture = await create('dev');
    (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('button')!.click();
    await settle(fixture);
    const dialog = overlay()!.querySelector('nri-tester-report-dialog') as HTMLElement;
    const submit = dialog.querySelector<HTMLButtonElement>('button.submit')!;
    submit.click();
    await settle(fixture);
    http.expectNone('/api/tester-reports');
    expect(dialog.textContent).toContain('Опишіть, будь ласка, що сталося.');

    dialog.querySelector<HTMLElement>('[data-kind="idea"] input')!.click();
    const textarea = dialog.querySelector<HTMLTextAreaElement>('textarea')!;
    textarea.value = '  Додайте темну тему  ';
    textarea.dispatchEvent(new Event('input'));
    submit.click();
    await settle(fixture);
    const req = http.expectOne('/api/tester-reports');
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({
      kind: 'idea',
      text: 'Додайте темну тему',
      context: {
        url: location.href.split('#')[0],
        theme: 'neon-signs',
        viewportWidth: innerWidth,
        viewportHeight: innerHeight,
        userAgent: navigator.userAgent,
        version: runtimeConfig.version,
      },
    });
    req.flush({ id: 1 }, { status: 201, statusText: 'Created' });
    await settle(fixture);
    expect(dialog.querySelector('[role="status"]')?.textContent).toContain(
      'Дякуємо! Звіт надіслано.',
    );
    expect(dialog.querySelector('button.submit')).toBeNull();
  });

  describe('сервер старої версії (без `version`)', () => {
    const url = '/api/tester-reports';
    const bad = { status: 400, statusText: 'Bad Request' };
    const unknown = (...keys: string[]) => ({
      error: { code: 'VALIDATION', details: [{ code: 'unrecognized_keys', keys }] },
    });
    async function send() {
      const fixture = await create('dev');
      (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('button')!.click();
      await settle(fixture);
      const dialog = overlay()!.querySelector('nri-tester-report-dialog') as HTMLElement;
      const textarea = dialog.querySelector<HTMLTextAreaElement>('textarea')!;
      textarea.value = 'Баг';
      textarea.dispatchEvent(new Event('input'));
      dialog.querySelector<HTMLButtonElement>('button.submit')!.click();
      await settle(fixture);
      return { dialog, sync: () => settle(fixture) };
    }

    it('одна повторна спроба без `version`; решта тіла — та сама', async () => {
      const { dialog, sync } = await send();
      const first = http.expectOne(url);
      const { version, ...context } = first.request.body.context;
      expect(version).toBe(runtimeConfig.version);
      first.flush(unknown('version'), bad);
      await sync();
      const retry = http.expectOne(url);
      expect(retry.request.body).toEqual({ ...first.request.body, context });
      retry.flush({ id: 1 }, { status: 201, statusText: 'Created' });
      await sync();
      expect(dialog.querySelector('[role="status"]')?.textContent).toContain('Дякуємо!');
    });

    it('друга відмова — помилка, третьої спроби немає', async () => {
      const { dialog, sync } = await send();
      for (let i = 0; i < 2; i++) {
        http.expectOne(url).flush(unknown('version'), bad);
        await sync();
      }
      http.expectNone(url);
      expect(dialog.querySelector('[role="alert"]')).not.toBeNull();
    });

    it('інша помилка перевірки — без повторної спроби', async () => {
      const { dialog, sync } = await send();
      http.expectOne(url).flush(unknown('other'), bad);
      await sync();
      http.expectNone(url);
      expect(dialog.querySelector('[role="alert"]')).not.toBeNull();
    });
  });

  it('dev: server error is shown in the dialog (rate limit)', async () => {
    const fixture = await create('dev');
    (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('button')!.click();
    await settle(fixture);
    const dialog = overlay()!.querySelector('nri-tester-report-dialog') as HTMLElement;
    const textarea = dialog.querySelector<HTMLTextAreaElement>('textarea')!;
    textarea.value = 'Баг';
    textarea.dispatchEvent(new Event('input'));
    dialog.querySelector<HTMLButtonElement>('button.submit')!.click();
    await settle(fixture);
    http
      .expectOne('/api/tester-reports')
      .flush({ error: { code: 'RATE_LIMITED' } }, { status: 429, statusText: 'Too Many' });
    await settle(fixture);
    expect(dialog.querySelector('[role="alert"]')?.textContent).toContain('Забагато спроб');
  });
});
