import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { MatDialog } from '@angular/material/dialog';
import { provideTranslateService } from '@ngx-translate/core';
import { Subject, firstValueFrom } from 'rxjs';
import type { MeDto } from '@nri/shared';
import { AuthStore } from '../../core/auth/auth.store';
import { SocketService } from '../../core/realtime/socket.service';
import { ThemeService } from '../../theming/theme.service';
import { ReportMenu } from './report-menu';
import { DEPLOY_ENV, REPORT_NARROW_QUERY } from './report-visibility';

const me = { publicId: 'tester0001', nickname: 'Тестер', status: 'active' } as MeDto;
const DIALOG = 'nri-tester-report-dialog';

describe('ReportMenu', () => {
  let onMedia: (e: MediaQueryListEvent) => void;

  function create(env: string, narrow = true) {
    const real = window.matchMedia?.bind(window);
    vi.stubGlobal('matchMedia', (q: string) =>
      q === REPORT_NARROW_QUERY
        ? {
            matches: narrow,
            addEventListener: (_: string, l: typeof onMedia) => (onMedia = l),
            removeEventListener: vi.fn(),
          }
        : (real?.(q) ?? { matches: false, addEventListener: vi.fn(), addListener: vi.fn() }),
    );
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideTranslateService(),
        { provide: DEPLOY_ENV, useValue: env },
        { provide: ThemeService, useValue: { theme: signal('neon-signs').asReadonly() } },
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
    return TestBed.inject(ReportMenu);
  }

  afterEach(() => {
    vi.unstubAllGlobals();
    document.querySelector('.cdk-overlay-container')?.replaceChildren();
    document.querySelectorAll('[data-test]').forEach((e) => e.remove());
  });

  it.each([
    ['dev', null, true, 'testerReport'],
    ['dev', me, true, 'testerReport'],
    ['prod', null, false, 'testerReport.feedback'],
    ['prod', me, true, 'testerReport.feedback'],
    ['local', null, false, 'testerReport.feedback'],
  ] as const)('%s, signed in: %o → visible %s', (env, user, visible, texts) => {
    const menu = create(env);
    TestBed.inject(AuthStore).setMe(user);
    expect(menu.visible()).toBe(visible);
    expect(menu.texts).toBe(texts);
  });

  it('only on a narrow screen, follows the width', () => {
    const menu = create('dev', false);
    expect(menu.visible()).toBe(false);
    onMedia({ matches: true } as MediaQueryListEvent);
    expect(menu.visible()).toBe(true);
  });

  const button = (cls = '') => {
    const b = document.createElement('button');
    b.className = cls;
    b.dataset['test'] = '';
    document.body.append(b);
    return b;
  };
  async function close() {
    const ref = TestBed.inject(MatDialog).getDialogById(DIALOG)!;
    ref.close();
    await firstValueFrom(ref.afterClosed(), { defaultValue: undefined });
  }

  it('opens one dialog; closing it returns focus to the menu button', async () => {
    const menu = create('prod');
    TestBed.inject(AuthStore).setMe(me);
    const trigger = button();
    await Promise.all([menu.open(trigger), menu.open(trigger)]);
    const dialog = TestBed.inject(MatDialog);
    expect(dialog.openDialogs).toHaveLength(1);
    expect(dialog.openDialogs[0]!.componentInstance.data).toMatchObject({
      publicId: me.publicId,
      feedback: true,
      context: { theme: 'neon-signs' },
    });
    await close();
    expect(document.activeElement).toBe(trigger);
  });

  it('the menu button is gone meanwhile: focus goes to the visible report button', async () => {
    const menu = create('dev');
    const trigger = button();
    const floating = button('tester-report');
    await menu.open(trigger);
    trigger.remove();
    await close();
    expect(document.activeElement).toBe(floating);
  });
});
