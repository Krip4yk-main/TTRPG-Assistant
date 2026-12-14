import { signal } from '@angular/core';
import { ComponentFixture, DeferBlockState, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter, withComponentInputBinding } from '@angular/router';
import { provideTranslateService } from '@ngx-translate/core';
import { Subject } from 'rxjs';
import type { MeDto } from '@nri/shared';
import { QuestBoardShell } from './quest-board-shell';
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

describe('QuestBoardShell (slot «shell»)', () => {
  let fixture: ComponentFixture<QuestBoardShell>;
  let http: HttpTestingController;
  let el: HTMLElement;

  const settle = async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [QuestBoardShell],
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
    fixture = TestBed.createComponent(QuestBoardShell);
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

  it('GM view: «My games» and «New game» in the nav and in the narrow-screen menu', async () => {
    TestBed.inject(ViewModeStore).setMode('gm');
    await settle();
    expect(el.querySelector('.nav a[href="/my-games"]')).not.toBeNull();
    expect(el.querySelector('.nav a[href="/games/new"]')).not.toBeNull();
    expect(el.querySelector('a[href="/my-applications"]')).toBeNull();
    el.querySelector<HTMLButtonElement>('.nav-menu-button')!.click();
    await settle();
    const menu = document.querySelector('.mat-mdc-menu-panel')!;
    expect(menu.querySelector('a[href="/my-games"]')).not.toBeNull();
    expect(menu.querySelector('a[href="/games/new"]')).not.toBeNull();
  });

  it('brand shows the shared d20 mark', async () => {
    await settle();
    expect(el.querySelector('.brand nri-brand-mark')).not.toBeNull();
  });

  it('player view shows «My applications»', async () => {
    TestBed.inject(ViewModeStore).setMode('player');
    await settle();
    expect(el.querySelector('.nav a[href="/my-applications"]')).not.toBeNull();
    expect(el.querySelector('a[href="/my-games"]')).not.toBeNull();
    expect(el.querySelector('a[href="/games/new"]')).toBeNull();
  });

  it('view-mode toggle switches the mode', async () => {
    TestBed.inject(ViewModeStore).setMode('player');
    await settle();
    const gm = Array.from(el.querySelectorAll<HTMLButtonElement>('.view-mode button')).find((b) =>
      b.textContent!.includes('shell.viewMode.gm'),
    )!;
    gm.click();
    await settle();
    expect(TestBed.inject(ViewModeStore).mode()).toBe('gm');
  });

  it('account button shows the nickname initial and opens the account menu', async () => {
    await settle();
    const avatar = el.querySelector<HTMLButtonElement>('button.avatar')!;
    expect(avatar.getAttribute('aria-label')).toBe('shell.accountMenu');
    expect(avatar.textContent!.trim()).toBe('G');
    avatar.click();
    await settle();
    const menu = document.querySelector('.mat-mdc-menu-panel')!;
    expect(menu.querySelector('a[href="/users/abcdefghjk"]')).not.toBeNull();
    expect(menu.querySelector('a[href="/account"]')).not.toBeNull();
    expect(menu.querySelector('a[href="/admin"]')).toBeNull();
    expect(menu.textContent).toContain('shell.logout');
  });

  it('staff sees «Admin» in the account menu', async () => {
    TestBed.inject(AuthStore).setMe({ ...me, role: 'moderator' });
    await settle();
    el.querySelector<HTMLButtonElement>('button.avatar')!.click();
    await settle();
    expect(document.querySelector('.mat-mdc-menu-panel a[href="/admin"]')).not.toBeNull();
  });

  it('guest gets the login link and no account controls', async () => {
    TestBed.inject(AuthStore).setMe(null);
    await settle();
    expect(el.querySelector('a[href="/login"]')).not.toBeNull();
    expect(el.querySelector('button.avatar')).toBeNull();
    expect(el.querySelector('.view-mode')).toBeNull();
    expect(el.querySelectorAll('nri-guest-theme-toggle button[aria-pressed]')).toHaveLength(2);
  });

  it('a logged-in user does not see the guest design toggle', async () => {
    await settle();
    expect(el.querySelector('nri-guest-theme-toggle [role="group"]')).toBeNull();
  });

  it('has the skip link, the main landmark and the footer «About» link', async () => {
    await settle();
    expect(el.querySelector('a.skip-link[href="#main-content"]')).not.toBeNull();
    expect(el.querySelector('main#main-content')).not.toBeNull();
    expect(el.querySelector('footer a[href="/about"]')).not.toBeNull();
    expect(el.querySelector('footer a[href="/updates"]')?.textContent).toContain('shell.updates');
    expect(el.querySelector('footer a[href="/sponsors"]')?.textContent).toContain('shell.sponsors');
    expect(el.querySelector('footer a[href="/sponsors/list"]')?.textContent).toContain(
      'shell.sponsorsList',
    );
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
});
