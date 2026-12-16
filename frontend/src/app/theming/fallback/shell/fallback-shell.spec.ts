import { signal } from '@angular/core';
import { ComponentFixture, DeferBlockState, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter, withComponentInputBinding } from '@angular/router';
import { provideTranslateService } from '@ngx-translate/core';
import { Subject } from 'rxjs';
import type { MeDto } from '@nri/shared';
import { FallbackShell } from './fallback-shell';
import { routes } from '../../../app.routes';
import { runtimeConfig } from '../../../../environments/runtime-config';
import { AuthStore } from '../../../core/auth/auth.store';
import { PublicConfigStore } from '../../../core/config/public-config.store';
import { ReportMenu } from '../../../shared/tester-report/report-menu';
import { SocketService } from '../../../core/realtime/socket.service';

const me = {
  id: 1,
  publicId: 'abcdefghjk',
  nickname: 'Gandalf',
  avatarUrl: null,
  birthDate: '1990-01-01',
  role: 'user',
  status: 'active',
  timezone: 'Europe/Kyiv',
  locale: 'uk',
  uiTheme: 'quest-board',
  availableThemes: ['quest-board'],
  uiPrefs: { tearAnimation: true, sendAnimation: true },
  myLimits: [],
  defaultView: 'player',
  avatarSource: 'auto',
  customAvatarUrl: null,
  avatarOptions: [],
  identities: [],
} satisfies MeDto;

describe('FallbackShell', () => {
  let fixture: ComponentFixture<FallbackShell>;
  let http: HttpTestingController;
  let el: HTMLElement;

  const settle = async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [FallbackShell],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter(routes, withComponentInputBinding()),
        provideTranslateService(),
        {
          provide: SocketService,
          useValue: {
            connect: vi.fn(),
            disconnect: vi.fn(),
            on: () => new Subject(),
            connected$: new Subject(),
            isConnected: () => false,
            sessionLost$: new Subject(),
          },
        },
      ],
    }).compileComponents();
    TestBed.inject(AuthStore).setMe(me);
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(FallbackShell);
    el = fixture.nativeElement as HTMLElement;
  });

  afterEach(() => {
    // Дзвіночок сповіщень тягне лічильник непрочитаних для активного користувача.
    http.match('/api/me/notifications/unread-count').forEach((r) => r.flush({ count: 0 }));
    // «Оцінити» (окремий відкладений блок) тягне список відкритих оцінок.
    http.match('/api/me/ratings/pending').forEach((r) => r.flush([]));
    // Банер санкцій (відкладений блок) тягне мої чинні санкції.
    http.match('/api/me/sanctions').forEach((r) => r.flush([]));
    http.match('/api/me/text-alerts').forEach((r) => r.flush({ items: [] }));
    http.verify();
    localStorage.clear();
  });

  it('footer: the service version is its last element', async () => {
    await settle();
    const meta = el.querySelector('footer')!.lastElementChild!;
    expect(meta.textContent).toContain('©');
    const last = meta.lastElementChild!;
    expect(last.tagName).toBe('NRI-APP-VERSION');
    expect(last.textContent!.trim()).toBe(`v${runtimeConfig.version}`);
  });

  it('footer: the report button block (deferred), its place is reserved meanwhile', async () => {
    await settle();
    const block = (await fixture.getDeferBlocks()).at(-1)!;
    await block.render(DeferBlockState.Placeholder);
    expect(el.querySelector('footer .report-placeholder')).not.toBeNull();
    await block.render(DeferBlockState.Complete);
    expect(el.querySelector('footer nri-tester-report')).not.toBeNull();
  });

  it('narrow header: «Відгук» (there is no menu here)', async () => {
    const visible = signal(true);
    const open = vi.fn();
    Object.assign(TestBed.inject(ReportMenu), { visible, open });
    await settle();
    const item = el.querySelector<HTMLButtonElement>('header .report-item')!;
    expect(item.textContent).toContain('testerReport.feedback.button');
    item.click();
    expect(open).toHaveBeenCalledWith(item);
    visible.set(false);
    await settle();
    expect(el.querySelector('header .report-item')).toBeNull();
  });

  it('footer: the games channel link only when the config provides it', async () => {
    await settle();
    expect(el.querySelector('footer a[href^="https://t.me/"]')).toBeNull();
    const loaded = TestBed.inject(PublicConfigStore).ensureLoaded();
    http.expectOne('/api/public-config').flush({
      telegramBotUsername: null,
      providers: { telegram: false, google: false, discord: false },
      gamesChannelEnabled: true,
      gamesChannelUrl: 'https://t.me/nri_games',
    });
    await loaded;
    await settle();
    const a = el.querySelector<HTMLAnchorElement>('footer a[href="https://t.me/nri_games"]')!;
    expect(a.textContent).toContain('shell.channel');
    expect(a.rel).toContain('noopener');
  });

  it('footer: «Партнери» only when the config says there are partners (Plan 82)', async () => {
    await settle();
    expect(el.querySelector('footer a[href="/partners"]')).toBeNull();
    const loaded = TestBed.inject(PublicConfigStore).ensureLoaded();
    http.expectOne('/api/public-config').flush({
      telegramBotUsername: null,
      providers: { telegram: false, google: false, discord: false },
      partners: true,
    });
    await loaded;
    await settle();
    expect(el.querySelector('footer a[href="/partners"]')?.textContent).toContain('shell.partners');
  });

  it('footer links «About» and «Sponsors»', async () => {
    await settle();
    expect(el.querySelector('footer a[href="/about"]')).not.toBeNull();
    expect(el.querySelector('footer a[href="/updates"]')?.textContent).toContain('shell.updates');
    expect(el.querySelector('footer a[href="/sponsors"]')?.textContent).toContain('shell.sponsors');
    expect(el.querySelector('footer a[href="/sponsors/list"]')?.textContent).toContain(
      'shell.sponsorsList',
    );
  });
});
