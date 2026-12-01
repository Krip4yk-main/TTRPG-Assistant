import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter, Router, RouterOutlet } from '@angular/router';
import { Subject } from 'rxjs';
import { DEFAULT_UI_PREFS, type MeDto, type ThemeId } from '@nri/shared';
import { AuthStore } from '../core/auth/auth.store';
import { SocketService } from '../core/realtime/socket.service';
import { FALLBACK_SLOTS } from './fallback/fallback-slots';
import { PageDesign } from './page-design';
import { Slot } from './slot';
import type { ThemeSlots } from './slots';
import { THEME_REGISTRY, THEMES, type ThemeDefinition } from './theme.registry';
import { PAGE_DESIGN_OFF_KEY, THEME_STORAGE_KEY, ThemeService } from './theme.service';

/* eslint-disable no-restricted-syntax -- приклади лише для цих тестів */
@Component({
  imports: [RouterOutlet],
  template: '<header>A</header><main><router-outlet /></main>',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class ShellA {}

@Component({
  imports: [RouterOutlet],
  template: '<header>B</header><main><router-outlet /></main>',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class ShellB {}

let created = 0;

@Component({
  template: '<input class="page" />',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class Page {
  readonly design = inject(PageDesign);
  constructor() {
    created++;
  }
}

@Component({ template: 'other', changeDetection: ChangeDetectionStrategy.OnPush })
class Other {}

@Component({
  selector: 'nri-host',
  imports: [Slot],
  template: '<nri-slot name="shell" />',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class Host {}
/* eslint-enable no-restricted-syntax */

const slots = (shell: unknown) => ({ ...FALLBACK_SLOTS, shell }) as unknown as ThemeSlots;

/** Гостьові дизайни — каркас A, решта — B. */
function registry(): Record<ThemeId, ThemeDefinition> {
  const a = () => Promise.resolve(slots(ShellA));
  const b = () => Promise.resolve(slots(ShellB));
  return Object.fromEntries(
    Object.entries(THEMES).map(([id, d]) => [
      id,
      { ...d, loadSlots: id === 'quest-board' || id === 'night-city' ? a : b },
    ]),
  ) as Record<ThemeId, ThemeDefinition>;
}

const user = {
  id: 'me',
  publicId: 'me00000000',
  role: 'user',
  status: 'active',
  uiTheme: 'night-city',
  uiPrefs: DEFAULT_UI_PREFS,
  availableThemes: Object.keys(THEMES),
} as unknown as MeDto;

describe('page design', () => {
  let themes: ThemeService;
  let router: Router;
  let el: HTMLElement;
  let stable: () => Promise<void>;

  async function open(me: MeDto | null, url = '/users/a') {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([
          { path: 'users/:id', component: Page },
          { path: 'other', component: Other },
        ]),
        { provide: THEME_REGISTRY, useValue: registry() },
        {
          provide: SocketService,
          useValue: {
            connect: vi.fn(),
            disconnect: vi.fn(),
            sessionLost$: new Subject(),
            on: () => new Subject(),
          },
        },
      ],
    });
    TestBed.inject(AuthStore).setMe(me);
    themes = TestBed.inject(ThemeService);
    router = TestBed.inject(Router);
    await themes.init();
    const fixture = TestBed.createComponent(Host);
    el = fixture.nativeElement as HTMLElement;
    stable = async () => {
      // Бандли стилів у тестах не вантажаться: «завантажуємо» їх самі.
      for (let i = 0; i < 4; i++) {
        await fixture.whenStable();
        await new Promise((r) => setTimeout(r));
        document.head
          .querySelectorAll('link#nri-theme-style')
          .forEach((l) => l.dispatchEvent(new Event('load')));
      }
      fixture.detectChanges();
      await fixture.whenStable();
    };
    await router.navigateByUrl(url);
    await stable();
  }

  const offer = async (id: string | null | undefined) => {
    TestBed.inject(PageDesign).offer(id);
    await stable();
  };
  const shell = () => el.querySelector('header')?.textContent;

  beforeEach(() => {
    created = 0;
  });
  afterEach(() => {
    document.head.querySelectorAll('link#nri-theme-style').forEach((l) => l.remove());
    localStorage.clear();
    sessionStorage.clear();
  });

  it('a guest sees the page in its design and gets the own one back anywhere else', async () => {
    await open(null);
    expect(themes.theme()).toBe('quest-board');
    const stored = localStorage.getItem(THEME_STORAGE_KEY);
    await offer('dungeon');
    expect(themes.theme()).toBe('dungeon');
    // Запит і якір — та сама сторінка.
    await router.navigateByUrl('/users/a?x=1#b');
    await stable();
    expect(themes.theme()).toBe('dungeon');
    expect(themes.available()).toEqual(['quest-board', 'night-city']);
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe(stored);
    await router.navigateByUrl('/other');
    await stable();
    expect(themes.theme()).toBe('quest-board');
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe(stored);
  });

  it('the page is the same one after the shell changed there and back', async () => {
    await open(user);
    expect(shell()).toBe('A');
    const input = el.querySelector<HTMLInputElement>('.page')!;
    input.value = 'введене';
    await offer('dungeon');
    expect(shell()).toBe('B');
    expect(el.querySelector('.page')).toBe(input);
    expect(input.value).toBe('введене');
    await router.navigateByUrl('/other');
    await stable();
    expect(shell()).toBe('A');
    expect(el.textContent).toContain('other');
    expect(created).toBe(1);
    // Наступний перехід — звичайний: сторінка створюється.
    await router.navigateByUrl('/users/b');
    await stable();
    expect(created).toBe(2);
    expect(themes.theme()).toBe('night-city');
  });

  it('another person: the design of the first one goes at once', async () => {
    await open(user);
    await offer('dungeon');
    await router.navigateByUrl('/users/b');
    await stable();
    expect(themes.theme()).toBe('night-city');
    await offer('magicpunk');
    expect(themes.theme()).toBe('magicpunk');
    await offer(undefined);
    expect(themes.theme()).toBe('night-city');
  });

  it('switches: off in the account, off for the tab, the same or an unknown design', async () => {
    await open(user);
    await offer('night-city');
    expect(themes.pageDesign()).toBeNull();
    await offer('from-the-future');
    expect(themes.theme()).toBe('night-city');
    await offer('dungeon');
    themes.setPageDesignOff(true);
    await stable();
    expect(themes.theme()).toBe('night-city');
    expect(themes.pageDesign()).toBe('dungeon');
    expect(sessionStorage.getItem(PAGE_DESIGN_OFF_KEY)).toBe('1');
    themes.setPageDesignOff(false);
    await stable();
    expect(themes.theme()).toBe('dungeon');
    TestBed.inject(AuthStore).setMe({
      ...user,
      uiPrefs: { ...DEFAULT_UI_PREFS, othersDesign: false },
    });
    await stable();
    expect(themes.theme()).toBe('night-city');
    expect(themes.pageDesign()).toBeNull();
  });

  it('a page in a guest design: the guest choice wins, and the note agrees', async () => {
    localStorage.setItem('nri.theme.guest', 'night-city');
    await open(null);
    await offer('night-city');
    expect(themes.pageDesign()).toBeNull();
    void themes.select('quest-board');
    await stable();
    expect(themes.theme()).toBe('quest-board');
    expect(themes.pageDesign()).toBe('night-city');
    expect(themes.pageDesignOff()).toBe(true);
  });

  it('focus in the page survives the shell change', async () => {
    await open(user);
    document.body.append(el);
    const input = el.querySelector<HTMLInputElement>('.page')!;
    input.focus();
    expect(document.activeElement).toBe(input);
    await offer('dungeon');
    expect(shell()).toBe('B');
    expect(document.activeElement).toBe(input);
    el.remove();
  });

  it('the hint for the next start follows the own design under a page design', async () => {
    await open(user);
    await offer('dungeon');
    TestBed.inject(AuthStore).setMe({ ...user, uiTheme: 'dungeon' });
    await stable();
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('dungeon');
  });

  it('the guest switch on such a page brings the guest design back', async () => {
    await open(null);
    await offer('dungeon');
    void themes.select('night-city');
    await stable();
    expect(themes.theme()).toBe('night-city');
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('night-city');
  });
});
