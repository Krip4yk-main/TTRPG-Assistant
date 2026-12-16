import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { provideTranslateService } from '@ngx-translate/core';
import { Subject } from 'rxjs';
import type { MeDto, UserRole } from '@nri/shared';
import { AuthStore } from '../../../core/auth/auth.store';
import { SocketService } from '../../../core/realtime/socket.service';
import { AdminShell } from './admin-shell';

const me = (role: UserRole): MeDto => ({
  id: 1,
  publicId: 'abcdefghjk',
  nickname: 'Frodo',
  avatarUrl: null,
  birthDate: '1990-01-01',
  role,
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
});

describe('AdminShell', () => {
  async function tabsFor(role: UserRole): Promise<string[]> {
    await TestBed.configureTestingModule({
      imports: [AdminShell],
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
            connected$: new Subject(),
            sessionLost$: new Subject(),
          },
        },
      ],
    }).compileComponents();
    TestBed.inject(AuthStore).setMe(me(role));
    const fixture = TestBed.createComponent(AdminShell);
    fixture.detectChanges();
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    return [...el.querySelectorAll('a[mat-tab-link]')].map((a) => a.getAttribute('data-tab')!);
  }

  it('a moderator sees complaints, users, appeals, ratings, texts and dead games — no roles, catalog, sponsors or log', async () => {
    expect(await tabsFor('moderator')).toEqual([
      'complaints',
      'reports',
      'users',
      'appeals',
      'ratings',
      'texts',
      'dead-games',
    ]);
  });

  it.each(['admin', 'owner'] as const)(
    '%s also sees roles, the catalog, sponsors, the log and services health',
    async (role) => {
      expect(await tabsFor(role)).toEqual([
        'complaints',
        'reports',
        'users',
        'appeals',
        'ratings',
        'texts',
        'dead-games',
        'roles',
        'catalog',
        'sponsors',
        'partners',
        'digest',
        'traffic',
        'log',
        'health',
        'tester-reports',
      ]);
    },
  );

  it('shows how many new items wait on the queue tabs (only non-zero)', async () => {
    await tabsFor('moderator');
    const fixture = TestBed.createComponent(AdminShell);
    fixture.detectChanges();
    const http = TestBed.inject(HttpTestingController);
    for (const req of http.match('/api/admin/counts'))
      req.flush({ complaints: 5, appeals: 0, texts: 2 });
    await fixture.whenStable();
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const count = (tab: string) =>
      el.querySelector(`a[data-tab="${tab}"] .tab-count`)?.textContent?.trim() ?? null;
    expect(count('complaints')).toBe('5');
    expect(count('appeals')).toBeNull();
    expect(count('texts')).toBe('2');
    expect(count('users')).toBeNull();
  });
});
