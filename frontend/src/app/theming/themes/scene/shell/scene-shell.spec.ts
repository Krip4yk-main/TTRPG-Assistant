import { signal } from '@angular/core';
import { ComponentFixture, DeferBlockState, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Router, provideRouter, withComponentInputBinding } from '@angular/router';
import { provideTranslateService } from '@ngx-translate/core';
import { Subject } from 'rxjs';
import type { MeDto } from '@nri/shared';
import { SceneShell } from './scene-shell';
import { routes } from '../../../../app.routes';
import { runtimeConfig } from '../../../../../environments/runtime-config';
import { AuthStore } from '../../../../core/auth/auth.store';
import { PublicConfigStore } from '../../../../core/config/public-config.store';
import { ViewModeStore } from '../../../../core/view-mode/view-mode.store';
import { ReportMenu } from '../../../../shared/tester-report/report-menu';
import { SocketService } from '../../../../core/realtime/socket.service';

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

describe('SceneShell (slot «shell»): home by view mode', () => {
  let fixture: ComponentFixture<SceneShell>;
  let http: HttpTestingController;
  let el: HTMLElement;

  const settle = async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [SceneShell],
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
    fixture = TestBed.createComponent(SceneShell);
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

  describe('phone menu: «Відгук»', () => {
    const report = (visible: boolean) => {
      const open = vi.fn();
      Object.assign(TestBed.inject(ReportMenu), { visible: signal(visible), open });
      return open;
    };
    const menuButton = () => el.querySelector<HTMLButtonElement>('button.nav-menu-button');
    const item = () =>
      document.querySelector<HTMLButtonElement>('.mat-mdc-menu-panel .report-item');

    afterEach(() => document.querySelector('.cdk-overlay-container')?.replaceChildren());

    it('opens the report with the menu button as the focus target', async () => {
      const open = report(true);
      await settle();
      menuButton()!.click();
      await settle();
      expect(item()!.textContent).toContain('testerReport.feedback.button');
      item()!.click();
      expect(open).toHaveBeenCalledWith(menuButton());
    });

    it('wide screen or no right to report: no item, the links stay', async () => {
      report(false);
      await settle();
      menuButton()!.click();
      await settle();
      expect(item()).toBeNull();
      expect(document.querySelector('.mat-mdc-menu-panel a[mat-menu-item]')).not.toBeNull();
    });

    it('a guest (dev) gets the menu for this item only; without it — no menu', async () => {
      const visible = signal(true);
      Object.assign(TestBed.inject(ReportMenu), { visible });
      TestBed.inject(AuthStore).setMe(null);
      await settle();
      menuButton()!.click();
      await settle();
      expect(document.querySelectorAll('.mat-mdc-menu-panel [mat-menu-item]')).toHaveLength(1);
      expect(item()).not.toBeNull();
      visible.set(false);
      await settle();
      expect(menuButton()).toBeNull();
    });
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

  it('GM view renders MyGames on /', async () => {
    TestBed.inject(ViewModeStore).setMode('gm');
    await TestBed.inject(Router).navigateByUrl('/');
    await settle();
    http.expectOne('/api/games/mine/overview').flush({ items: [], more: {}, totals: {} });
    await settle();
    expect(el.querySelector('nri-my-games')).not.toBeNull();
    expect(el.querySelector('nri-search-page')).toBeNull();
  });

  it('player view renders the game search on /', async () => {
    TestBed.inject(ViewModeStore).setMode('player');
    await TestBed.inject(Router).navigateByUrl('/');
    await settle();
    http.expectOne('/api/catalog').flush({ systems: [], genres: [], contentWarnings: [] });
    http
      .expectOne('/api/me/availability')
      .flush({ timezone: 'Europe/Kyiv', slots: [], busyDates: [] });
    await settle();
    http.expectOne('/api/games/search').flush({ items: [], nextCursor: null });
    await settle();
    expect(el.querySelector('nri-search-page')).not.toBeNull();
    expect(el.querySelector('nri-my-games')).toBeNull();
  });

  it('GM view shows "My games" and "New game" links in the toolbar', async () => {
    TestBed.inject(ViewModeStore).setMode('gm');
    await settle();
    expect(el.querySelector('a[href="/my-games"]')).not.toBeNull();
    expect(el.querySelector('a[href="/games/new"]')).not.toBeNull();
    expect(el.querySelector('a[href="/my-applications"]')).toBeNull();
  });

  it('the guest design toggle shows only for guests', async () => {
    await settle();
    expect(el.querySelector('nri-guest-theme-toggle [role="group"]')).toBeNull();
    TestBed.inject(AuthStore).setMe(null);
    await settle();
    expect(el.querySelectorAll('nri-guest-theme-toggle button[aria-pressed]')).toHaveLength(2);
    expect(el.querySelector('a[href="/login"]')).not.toBeNull();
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

  it('footer links «About» and «Sponsors»', async () => {
    await settle();
    expect(el.querySelector('footer a[href="/about"]')).not.toBeNull();
    expect(el.querySelector('footer a[href="/updates"]')?.textContent).toContain('shell.updates');
    expect(el.querySelector('footer a[href="/sponsors"]')?.textContent).toContain('shell.sponsors');
    expect(el.querySelector('footer a[href="/sponsors/list"]')?.textContent).toContain(
      'shell.sponsorsList',
    );
  });

  it('player view shows the "My applications" link', async () => {
    TestBed.inject(ViewModeStore).setMode('player');
    await settle();
    expect(el.querySelector('a[href="/my-applications"]')).not.toBeNull();
    expect(el.querySelector('a[href="/my-games"]')).not.toBeNull();
    expect(el.querySelector('a[href="/games/new"]')).toBeNull();
  });

  it('active user gets the notification bell (deferred chunk, reserved placeholder)', async () => {
    await settle();
    // Перший відкладений блок — «Оцінити», другий — дзвіночок.
    const [, block] = await fixture.getDeferBlocks();
    await block!.render(DeferBlockState.Placeholder);
    expect(el.querySelector('.bell-placeholder')).not.toBeNull();
    await block!.render(DeferBlockState.Complete);
    await settle();
    expect(el.querySelector('nri-notification-bell button.bell')).not.toBeNull();
    http.expectOne('/api/me/notifications/unread-count').flush({ count: 0 });
  });

  it('/my-applications renders the page', async () => {
    TestBed.inject(ViewModeStore).setMode('player');
    await TestBed.inject(Router).navigateByUrl('/my-applications');
    await settle();
    http.expectOne('/api/me/applications/overview').flush({ items: [], more: {}, totals: {} });
    await settle();
    expect(el.querySelector('nri-my-applications')).not.toBeNull();
  });
});
