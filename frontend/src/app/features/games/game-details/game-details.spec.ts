import { LiveAnnouncer } from '@angular/cdk/a11y';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Router, provideRouter, withComponentInputBinding } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { Meta, Title } from '@angular/platform-browser';
import { provideTranslateService, TranslateService } from '@ngx-translate/core';
import { MatDialog } from '@angular/material/dialog';
import { of, Subject } from 'rxjs';
import type { ApplicationDto, CatalogDto, GameViewDto, MeDto, PublicGameDto } from '@nri/shared';
import type { GameShare } from '../game-share/game-share';
import { GameDetails } from './game-details';
import { AuthStore } from '../../../core/auth/auth.store';
import { PublicConfigStore } from '../../../core/config/public-config.store';
import { SocketService } from '../../../core/realtime/socket.service';
import { browserZone } from '../../../core/i18n/dates';
import { ApplyDialog } from '../../applications/apply-dialog/apply-dialog';
import { LeaveDialog } from '../../members/leave-dialog/leave-dialog';
import { ScheduleRuleDialog } from '../../sessions/schedule-rule-dialog/schedule-rule-dialog';
import { ConfirmDialog } from '../../../shared/confirm-dialog/confirm-dialog';
import { PauseDialog } from '../pause/pause-dialog';
import { ResumeDialog } from '../pause/resume-dialog';

const me = {
  id: 1,
  publicId: 'abcdefghjk',
  nickname: 'Frodo',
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

const catalog: CatalogDto = {
  systems: [
    {
      id: 1,
      slug: 'dnd5e',
      name: 'D&D 5e',
      defaultGenreId: 1,
      diceRules: null,
      publisher: null,
      publisherUrl: null,
      isFan: false,
    },
  ],
  genres: [{ id: 1, slug: 'fantasy' }],
  contentWarnings: [
    { id: 3, slug: 'violence' },
    { id: 4, slug: 'horror' },
  ],
};

const game: PublicGameDto = {
  id: 7,
  title: 'Туман над Дніпром',
  description: 'Детективна кампанія в туманному Києві.',
  system: { id: 1, name: 'D&D 5e' },
  systemOther: null,
  genreId: 1,
  gm: { publicId: 'zzzzzzzzzz', nickname: 'Gandalf', avatarUrl: null },
  format: 'offline',
  city: 'Київ',
  platform: null,
  kind: 'campaign',
  startsAt: '2027-03-02T17:00:00.000Z',
  durationMinutes: 240,
  startWindowMinutes: null,
  recurrence: 'weekly',
  weekdays: [1],
  minPlayers: 3,
  maxPlayers: 5,
  priceUah: null,
  ageRating: 'none',
  experience: 'beginner',
  language: 'uk',
  sessionsEstimate: null,
  playStyles: [],
  requirements: null,
  coverUrl: 'https://example.com/cover.png',
  applicationQuestions: [],
  customWarnings: ['Павуки'],
  contentWarningIds: [3, 4],
  safetyTools: [],
  lines: { warningIds: [], custom: [] },
  veils: { warningIds: [], custom: [] },
  showWhenFull: false,
  timezone: 'Europe/Kyiv',
  status: 'recruiting',
  nextSessionAt: '2027-03-02T17:00:00.000Z',
  nextSessionWindowMinutes: null,
  freeSlots: 2,
  publishedAt: '2026-11-01T10:00:00.000Z',
  startedAt: null,
  finishedAt: null,
  cancelledAt: null,
  pausedAt: null,
  createdAt: '2026-11-01T10:00:00.000Z',
  updatedAt: '2026-11-01T10:00:00.000Z',
  gmRating: null,
  closedByAdmin: false,
  viewer: { relation: 'none', applicationId: null },
};

const application: ApplicationDto = {
  id: 55,
  gameId: 7,
  status: 'pending',
  message: null,
  answers: [],
  questions: null,
  constraints: [],
  cancelReason: null,
  createdAt: '2026-11-25T10:00:00.000Z',
  decidedAt: null,
  membership: null,
};

/** Канал нових ігор налаштовано. */
const publicConfig = {
  loaded: () => true,
  gamesChannelEnabled: () => true,
  gamesChannelUrl: () => 'https://t.me/nri_games',
  shopKit: () => false,
  ensureLoaded: vi.fn(() => Promise.resolve()),
};

describe('GameDetails', () => {
  let harness: RouterTestingHarness;
  let http: HttpTestingController;
  let dialogOpen: ReturnType<typeof vi.fn>;
  let pings: Subject<unknown>;
  let socket: { request: ReturnType<typeof vi.fn>; send: ReturnType<typeof vi.fn> };
  /** Наступний `dialog.open(...)` закриється з `result`. */
  const nextDialog = (result: unknown) =>
    dialogOpen.mockReturnValueOnce({ afterClosed: () => of(result) });

  const settle = async () => {
    harness.detectChanges();
    await harness.fixture.whenStable();
    harness.detectChanges();
  };
  const el = () => harness.routeNativeElement!;

  async function open(
    user: MeDto | null,
    respond: (r: ReturnType<typeof expectGame>) => void,
    url = '/games/7',
  ) {
    // Типово діалог закривається без результату (напр. відкритий з `?action=`).
    dialogOpen = vi.fn(() => ({ afterClosed: () => of(undefined) }));
    pings = new Subject();
    socket = {
      request: vi.fn(() => Promise.resolve({ ok: true, members: true })),
      send: vi.fn(),
    };
    await TestBed.configureTestingModule({
      providers: [
        { provide: MatDialog, useValue: { open: dialogOpen } },
        { provide: PublicConfigStore, useValue: publicConfig },
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter(
          [
            { path: 'games/:id', component: GameDetails },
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
            on: (ev: string) => (ev === 'game.changed' ? pings : new Subject()),
            sessionLost$: new Subject(),
            connected$: new Subject(),
            isConnected: () => false,
            get request() {
              return socket.request;
            },
            get send() {
              return socket.send;
            },
          },
        },
      ],
    });
    TestBed.inject(AuthStore).setMe(user);
    http = TestBed.inject(HttpTestingController);
    harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(url, GameDetails);
    await settle();
    http.expectOne('/api/catalog').flush(catalog);
    respond(expectGame());
    await settle();
  }
  const expectGame = () => http.expectOne('/api/games/7');
  /** Учаснику й майстру сторінка підвантажує нотатки й налаштування календаря. */
  const flushNotesAndCalendar = (gm: boolean, autoBusy = true) => {
    http.expectOne('/api/me/settings').flush({ calendarAutoBusy: autoBusy });
    http
      .expectOne('/api/games/7/notes/private')
      .flush({ body: 'Моє приватне', version: 2, updatedAt: '2026-11-20T10:00:00.000Z' });
    if (gm) http.expectNone('/api/games/7/notes/shared');
    else http.expectOne('/api/games/7/notes/shared').flush({ pages: [] });
  };

  const targetsUrl = '/api/games/7/ratings/targets';
  const emptyTargets = {
    gameId: 7,
    gameTitle: 'Туман над Дніпром',
    sessionId: null,
    sessionStartsAt: null,
    kind: 'final',
    targets: [],
  };

  afterEach(() => {
    // Майстру й учасникам сторінка перевіряє, чи є кого оцінити підсумково.
    http.match(targetsUrl).forEach((r) => r.flush(emptyTargets));
    // Панель «Спільний час» (@defer) читає голосування гри — у цих тестах їх немає.
    http.match((r) => /^\/api\/games\/\d+\/polls$/.test(r.url)).forEach((r) => r.flush([]));
    // Панель «Кубики» (@defer) читає кидки гри.
    http
      .match((r) => /^\/api\/games\/\d+\/rolls$/.test(r.url))
      .forEach((r) => r.flush({ items: [] }));
    // Блоки «Вийшли» й «Заблоковані» майстра перевіряє members-panel.spec.ts.
    http.match((r) => r.url.endsWith('/bans')).forEach((r) => r.flush([]));
    http.match((r) => r.url.endsWith('/members/left')).forEach((r) => r.flush([]));
    http.match((r) => r.url.endsWith('/play-again')).forEach((r) => r.flush(null));
    http.match((r) => r.url.endsWith('/invite')).forEach((r) => r.flush({ invite: null }));
    http.verify();
  });

  it('shows full info and warnings as chips', async () => {
    await open(me, (r) => r.flush(game));
    const text = el().textContent!;
    expect(text).toContain('Туман над Дніпром');
    expect(text).toContain('Детективна кампанія');
    expect(text).toContain('D&D 5e');
    expect(text).toContain('Київ');
    expect(el().querySelector<HTMLImageElement>('img.cover')!.alt).toBeTruthy();
    expect(el().querySelectorAll('nri-warning-chip')).toHaveLength(3);
    expect(el().querySelector('a[href="/games/7/edit"]')).toBeNull();
    // Майстер нічого не зазначив про безпеку — блоку немає зовсім.
    expect(el().querySelector('section.safety')).toBeNull();
  });

  it('a compact «game safety» block: tools with expandable explanations, lines and veils', async () => {
    await open(me, (r) =>
      r.flush({
        ...game,
        safetyTools: ['x_card', 'open_door'],
        lines: { warningIds: [3], custom: [] },
        veils: { warningIds: [], custom: ['Павуки в темряві'] },
      }),
    );
    const block = el().querySelector<HTMLElement>('section.safety')!;
    expect(block.querySelector('h2')!.textContent).toContain('games.safety.title');
    const tools = block.querySelectorAll<HTMLDetailsElement>('details.tool');
    expect(tools).toHaveLength(2);
    expect(tools[0]!.open).toBe(false);
    expect(tools[0]!.querySelector('summary')!.textContent).toContain(
      'games.safety.tool.x_card.label',
    );
    expect(tools[0]!.textContent).toContain('games.safety.tool.x_card.hint');
    expect(block.querySelector('[data-kind="lines"]')!.textContent).toContain(
      'warnings.violence.label',
    );
    expect(block.querySelector('[data-kind="veils"]')!.textContent).toContain('Павуки в темряві');
  });

  it('only lines filled: no tools list, no veils row', async () => {
    await open(me, (r) => r.flush({ ...game, lines: { warningIds: [], custom: ['Павуки'] } }));
    const block = el().querySelector<HTMLElement>('section.safety')!;
    expect(block.querySelector('.tools')).toBeNull();
    expect(block.querySelector('[data-kind="veils"]')).toBeNull();
    expect(block.querySelector('[data-kind="lines"]')!.textContent).toContain('Павуки');
  });

  it('a broken cover URL hides the image instead of leaving a broken one', async () => {
    await open(me, (r) => r.flush(game));
    el().querySelector('img.cover')!.dispatchEvent(new Event('error'));
    await settle();
    expect(el().querySelector('img.cover')).toBeNull();
    expect(el().textContent).toContain('Туман над Дніпром');
  });

  it('a game closed by the administration carries the label; others do not', async () => {
    expect(game.closedByAdmin).toBe(false);
    await open(null, (r) =>
      r.flush({ ...game, status: 'cancelled', cancelledAt: game.updatedAt, closedByAdmin: true }),
    );
    expect(el().querySelector('.badge.closed-by-admin')!.textContent).toContain(
      'games.details.closedByAdmin',
    );
  });

  it('no «closed by the administration» label on a regular game', async () => {
    await open(null, (r) => r.flush(game));
    expect(el().querySelector('.closed-by-admin')).toBeNull();
  });

  describe('live updates', () => {
    const banner = () => document.querySelector<HTMLElement>('nri-update-banner .banner');

    it('watches the game room; a ping for this game shows the banner, refresh reloads and highlights', async () => {
      await open(me, (r) => r.flush(game));
      expect(socket.request).toHaveBeenCalledWith('game.watch', { gameId: 7 });
      expect(banner()).toBeNull();
      // Живий регіон є завжди — поява банера оголошується.
      expect(
        el().parentElement!.querySelector('nri-update-banner [aria-live="polite"]'),
      ).not.toBeNull();

      pings.next({ gameId: 8, scope: 'details' });
      await settle();
      expect(banner()).toBeNull();

      pings.next({ gameId: 7, scope: 'details' });
      await settle();
      expect(banner()!.textContent).toContain('live.updates');
      // Вміст не перечитується сам.
      http.expectNone('/api/games/7');

      banner()!.querySelector<HTMLButtonElement>('button.refresh')!.click();
      await settle();
      expectGame().flush({ ...game, title: 'Новий туман' });
      await settle();
      await settle();
      expect(el().textContent).toContain('Новий туман');
      expect(el().querySelector('header.head')!.classList).toContain('nri-flash');
      expect(banner()).toBeNull();
    });

    it('leaving the page unwatches the room', async () => {
      await open(me, (r) => r.flush(game));
      await harness.navigateByUrl('/elsewhere');
      expect(socket.send).toHaveBeenCalledWith('game.unwatch', { gameId: 7 });
    });

    it('a guest does not watch', async () => {
      await open(null, (r) => r.flush(game));
      expect(socket.request).not.toHaveBeenCalled();
    });
  });

  describe('applying', () => {
    const applyButton = () => el().querySelector<HTMLButtonElement>('button.apply');

    it('apply opens the dialog with the game warnings and questions; success shows "applied"', async () => {
      await open(me, (r) => r.flush({ ...game, applicationQuestions: ['Досвід?'] }));
      expect(applyButton()!.disabled).toBe(false);
      nextDialog({ status: 'applied', application });
      applyButton()!.click();
      await settle();
      expect(dialogOpen).toHaveBeenCalledWith(
        ApplyDialog,
        expect.objectContaining({
          data: {
            gameId: 7,
            title: 'Туман над Дніпром',
            warningSlugs: ['violence', 'horror'],
            customWarnings: ['Павуки'],
            questions: ['Досвід?'],
            safety: null,
            blockedPlayer: false,
            minorPaid: false,
          },
        }),
      );
      expect(el().querySelector('.relation')!.textContent).toContain('games.details.pending');
      expect(applyButton()).toBeNull();
      expect(el().querySelector('button.withdraw')).not.toBeNull();
      expect(el().querySelector('.notice-area')!.getAttribute('aria-live')).toBe('polite');
    });

    it('the dialog gets the game safety info when the GM filled it', async () => {
      await open(me, (r) =>
        r.flush({ ...game, safetyTools: ['session_zero'], veils: { warningIds: [4], custom: [] } }),
      );
      nextDialog(undefined);
      applyButton()!.click();
      await settle();
      expect(dialogOpen).toHaveBeenCalledWith(
        ApplyDialog,
        expect.objectContaining({
          data: expect.objectContaining({
            safety: {
              tools: ['session_zero'],
              lines: { slugs: [], custom: [] },
              veils: { slugs: ['horror'], custom: [] },
            },
          }),
        }),
      );
    });

    it('success already announced by the dialog effect shows the notice without a second announcement', async () => {
      await open(me, (r) => r.flush(game));
      nextDialog({ status: 'applied', application, announced: true });
      applyButton()!.click();
      await settle();
      const area = el().querySelector('.notice-area')!;
      expect(area.textContent).toContain('games.details.applied');
      expect(area.getAttribute('aria-live')).toBe('off');
    });

    it('cancelled dialog changes nothing', async () => {
      await open(me, (r) => r.flush(game));
      nextDialog(undefined);
      applyButton()!.click();
      await settle();
      expect(applyButton()).not.toBeNull();
    });

    it('409 APPLICATION_EXISTS from the dialog reloads the game and shows "already applied"', async () => {
      await open(me, (r) => r.flush(game));
      nextDialog({ status: 'exists' });
      applyButton()!.click();
      await settle();
      expectGame().flush({ ...game, viewer: { relation: 'pending', applicationId: 55 } });
      await settle();
      expect(el().querySelector('.relation')!.textContent).toContain('games.details.pending');
      expect(applyButton()).toBeNull();
    });

    it('pending: withdraw sends DELETE only after confirmation', async () => {
      await open(me, (r) =>
        r.flush({ ...game, viewer: { relation: 'pending', applicationId: 55 } }),
      );
      const withdraw = () => el().querySelector<HTMLButtonElement>('button.withdraw')!;

      nextDialog(false);
      withdraw().click();
      await settle();
      expect(dialogOpen).toHaveBeenLastCalledWith(ConfirmDialog, expect.anything());
      http.expectNone('/api/applications/55');

      nextDialog(true);
      withdraw().click();
      await settle();
      const req = http.expectOne('/api/applications/55');
      expect(req.request.method).toBe('DELETE');
      req.flush({ ...application, status: 'withdrawn' });
      await settle();
      expect(el().textContent).toContain('games.details.withdrawn');
      expect(applyButton()!.disabled).toBe(false);
    });

    it('member sees the "You are a member" badge instead of apply', async () => {
      await open(me, (r) =>
        r.flush({ ...game, viewer: { relation: 'member', applicationId: null } }),
      );
      expect(el().querySelector('.relation')!.textContent).toContain('games.details.member');
      expect(applyButton()).toBeNull();
      // Учасник бачить склад гри (без меню керування), сесії й свою заявку.
      http.expectOne('/api/games/7/members').flush([]);
      http.expectOne('/api/games/7/sessions').flush([]);
      http.expectOne('/api/me/applications/overview').flush({ items: [], more: {}, totals: {} });
      flushNotesAndCalendar(false);
      await settle();
      expect(el().querySelector('nri-sessions-list')).not.toBeNull();
      expect(el().querySelector('nri-members-panel')).not.toBeNull();
      expect(el().querySelector('button.member-menu')).toBeNull();
    });

    it('a blocked player: a nameless warning on the page and in the dialog description', async () => {
      await open(me, (r) =>
        r.flush({
          ...game,
          blockedPlayer: true,
          viewer: { relation: 'none', applicationId: null },
        }),
      );
      expect(el().querySelector('.blocked-player')!.textContent).toContain(
        'games.details.blockedPlayer',
      );
      expect(el().querySelector('.blocked-gm')).toBeNull();
      const open$ = vi
        .spyOn(TestBed.inject(MatDialog), 'open')
        .mockReturnValue({ afterClosed: () => of(undefined) } as never);
      applyButton()!.click();
      await settle();
      expect(open$).toHaveBeenCalledWith(
        ApplyDialog,
        expect.objectContaining({
          ariaDescribedBy: 'apply-blocked-player',
          data: expect.objectContaining({ blockedPlayer: true }),
        }),
      );
    });

    it('a blocked GM: a mark with a link to the list; none without the marks', async () => {
      await open(me, (r) => r.flush({ ...game, blockedGm: true }));
      expect(el().querySelector('.blocked-gm a')!.getAttribute('href')).toBe('/blacklist');
      expect(el().querySelector('.blocked-player')).toBeNull();
    });

    it('no block marks on a regular game', async () => {
      await open(me, (r) => r.flush(game));
      expect(el().querySelector('.block-marks')).toBeNull();
    });

    for (const relation of ['banned', 'blacklisted'] as const) {
      it(`${relation}: apply is disabled with an explanation`, async () => {
        await open(me, (r) => r.flush({ ...game, viewer: { relation, applicationId: null } }));
        expect(applyButton()!.disabled).toBe(true);
        const hintId = applyButton()!.getAttribute('aria-describedby')!;
        expect(el().querySelector(`#${hintId}`)!.textContent).toContain(
          `games.details.${relation}Hint`,
        );
      });
    }

    it('a game that does not accept applications: disabled with an explanation', async () => {
      await open(me, (r) => r.flush({ ...game, status: 'finished' }));
      expect(applyButton()!.disabled).toBe(true);
      const hintId = applyButton()!.getAttribute('aria-describedby')!;
      expect(el().querySelector(`#${hintId}`)!.textContent).toContain('games.details.closedHint');
    });

    describe('a oneshot whose start has passed (PROD-2)', () => {
      const MIN = 60_000;
      // Відносно «зараз»: початок `min` хвилин від поточного моменту, тривалість гри — 240 хв.
      const at = (min: number) =>
        ({
          ...game,
          kind: 'oneshot',
          recurrence: 'none',
          weekdays: [],
          startsAt: new Date(Date.now() + min * MIN).toISOString(),
        }) satisfies PublicGameDto;
      const started = () => at(-10);
      const ended = () => at(-241);
      const hint = () => el().querySelector('.apply-hint')?.textContent;

      for (const [name, make, key] of [
        ['started, not ended', started, 'games.details.startedHint'],
        ['ended', ended, 'games.details.heldHint'],
      ] as const) {
        it(`${name}: no apply button, the hint instead; also with showWhenFull`, async () => {
          await open(me, (r) => r.flush(make()));
          expect(applyButton()).toBeNull();
          expect(hint()).toContain(key);
          TestBed.resetTestingModule();
          await open(me, (r) => r.flush({ ...make(), status: 'started', showWhenFull: true }));
          expect(applyButton()).toBeNull();
          expect(hint()).toContain(key);
        });

        it(`${name}, guest: no login-to-apply link, the same text`, async () => {
          const guestView: PublicGameDto = { ...make() };
          delete guestView.viewer;
          await open(null, (r) => r.flush(guestView));
          expect(el().querySelector('a.apply-login')).toBeNull();
          expect(hint()).toContain(key);
        });
      }

      it('the start window postpones the end', async () => {
        await open(me, (r) => r.flush({ ...ended(), startWindowMinutes: 60 }));
        expect(hint()).toContain('games.details.startedHint');
      });

      it('pending: withdrawing stays possible', async () => {
        await open(me, (r) =>
          r.flush({ ...ended(), viewer: { relation: 'pending', applicationId: 3 } }),
        );
        expect(el().querySelector('button.withdraw')).not.toBeNull();
      });

      it('rescheduled ahead, a campaign or a closed game: as before', async () => {
        await open(me, (r) => r.flush(at(60)));
        expect(applyButton()!.disabled).toBe(false);
        TestBed.resetTestingModule();
        await open(me, (r) => r.flush({ ...ended(), kind: 'campaign' }));
        expect(applyButton()!.disabled).toBe(false);
        TestBed.resetTestingModule();
        await open(me, (r) => r.flush({ ...ended(), status: 'finished' }));
        expect(hint()).toContain('games.details.closedHint');
      });

      it('the start passed while the page was open: a click shows the state, not the dialog', async () => {
        await open(me, (r) => r.flush(at(1)));
        const button = applyButton()!;
        vi.setSystemTime(Date.now() + 2 * MIN);
        button.click();
        await settle();
        expect(dialogOpen).not.toHaveBeenCalled();
        expect(applyButton()).toBeNull();
        expect(hint()).toContain('games.details.startedHint');
        expect(el().querySelector('.notice-area')!.textContent!.trim()).toBe('');
        // Кнопка зникла — фокус не губиться.
        expect(document.activeElement).toBe(el().querySelector('.apply-hint'));
      });
    });

    it.each([
      ['a full game', { freeSlots: 0 }, true],
      ['a finished game', { status: 'finished', finishedAt: '2026-11-20T10:00:00.000Z' }, true],
      ['a cancelled game', { status: 'cancelled', cancelledAt: '2026-11-20T10:00:00.000Z' }, true],
      ['a recruiting game with seats', {}, false],
    ] as const)('«Similar open games» for a guest: %s → %s', async (_, patch, shown) => {
      const guestView: PublicGameDto = { ...game, ...patch } as PublicGameDto;
      delete guestView.viewer;
      await open(null, (r) => r.flush(guestView));
      expect(!!el().querySelector('.similar-placeholder')).toBe(shown);
      http.match(() => true);
    });

    it('«Similar open games» are not for the GM or a member', async () => {
      await open(me, (r) =>
        r.flush({ ...game, freeSlots: 0, viewer: { relation: 'member', applicationId: null } }),
      );
      expect(el().querySelector('.similar-placeholder')).toBeNull();
      http.match(() => true);
    });

    it('«Поділитися» — and for a guest; the copy result is shown on the page', async () => {
      const guestView: PublicGameDto = { ...game };
      delete guestView.viewer;
      await open(null, (r) => r.flush(guestView));
      expect(el().querySelector('nri-game-share button.share')).not.toBeNull();
      const share = harness.fixture.debugElement.query(
        (d) => (d.nativeElement as Element).tagName === 'NRI-GAME-SHARE',
      ).componentInstance as GameShare;
      share.result.emit({ copied: true, url: 'https://x/games/7' });
      await settle();
      expect(el().querySelector('.notice-area .nri-notice')!.textContent).toContain(
        'games.share.copied',
      );
      share.result.emit({ copied: false, url: 'https://x/games/7' });
      await settle();
      expect(el().querySelector('.notice-area .nri-alert')!.textContent).toContain(
        'games.share.copyFailed',
      );
      // Оголошення скопійовано — підказка, куди його вставити.
      share.result.emit({ announcement: true });
      await settle();
      expect(el().querySelector('.notice-area .nri-notice')!.textContent).toContain(
        'games.share.announce.copied',
      );
      // Картинка для сторіз не вдалася — помилка на сторінці.
      share.result.emit({ storyFailed: true });
      await settle();
      expect(el().querySelector('.notice-area .nri-alert')!.textContent).toContain(
        'games.share.storyFailed',
      );
      share.result.emit({ copied: false, url: 'https://x/games/7' });
      await settle();
      // Той самий результат удруге озвучується знову (жива область не змінилася б).
      const announce = vi.spyOn(TestBed.inject(LiveAnnouncer), 'announce').mockResolvedValue();
      for (const copied of [false, true, true]) {
        share.result.emit({ copied, url: 'https://x/games/7' });
        await settle();
      }
      expect(announce.mock.calls).toEqual([
        ['games.share.copyFailed', 'assertive'],
        ['games.share.copied', 'polite'],
        ['games.share.copied', 'polite'],
      ]);
      expect(el().querySelector('.notice-area')!.getAttribute('aria-live')).toBe('off');
    });

    it.each([
      ['pending', ['share', 'share-announce', 'share-story', 'withdraw', 'complain']],
      // «Вийти з гри» — унизу сторінки, не серед дій під назвою.
      ['member', ['share', 'share-announce', 'share-story', 'complain']],
    ] as const)('%s: secondary, then dangerous, «complain» last', async (relation, expected) => {
      await open(me, (r) => r.flush({ ...game, viewer: { relation, applicationId: 5 } }));
      const known = ['share', 'share-announce', 'share-story', 'withdraw', 'leave', 'complain'];
      const order = [...el().querySelectorAll('.actions button')].map((b) =>
        known.find((k) => b.classList.contains(k)),
      );
      expect(order).toEqual(expected);
      http.match(() => true);
    });

    it.each([
      ['a draft', { status: 'draft', publishedAt: null }],
      ['a cancelled draft (never published)', { status: 'cancelled', publishedAt: null }],
      ['closed by admin', { status: 'cancelled', closedByAdmin: true }],
    ])('no «Поділитися»: %s', async (_, patch) => {
      await open(me, (r) =>
        r.flush({ ...game, ...patch, gm: { ...game.gm, publicId: me.publicId } } as GameViewDto),
      );
      expect(el().querySelector('.game')).not.toBeNull();
      expect(el().querySelector('nri-game-share')).toBeNull();
      http.match(() => true);
    });

    it('guest gets a login link that returns to the game', async () => {
      const guestView: PublicGameDto = { ...game };
      delete guestView.viewer;
      await open(null, (r) => r.flush(guestView));
      expect(applyButton()).toBeNull();
      const link = el().querySelector<HTMLAnchorElement>('a.apply-login')!;
      expect(decodeURIComponent(link.getAttribute('href')!)).toContain('/login?returnTo=/games/7');
    });
  });

  it('the GM sees "Edit" instead of "Apply"', async () => {
    await open(me, (r) => r.flush({ ...game, gm: { ...game.gm, publicId: me.publicId } }));
    expect(el().querySelector('a[href="/games/7/edit"]')).not.toBeNull();
    expect(el().querySelector('button.apply')).toBeNull();
    expect(el().querySelector('a[href="/games/7/applications"]')).not.toBeNull();
    http
      .expectOne('/api/games/7/members')
      .flush([
        { publicId: 'pppppppppp', nickname: 'Sam', avatarUrl: null, joinedAt: game.createdAt },
      ]);
    http.expectOne('/api/games/7/sessions').flush([]);
    flushNotesAndCalendar(true);
    await settle();
    expect(el().querySelector('[data-member-id="pppppppppp"] button.member-menu')).not.toBeNull();
    // Майстер не подає заявок — власні заявки не запитуються; кнопки виходу немає.
    http.expectNone('/api/me/applications/overview');
    expect(el().querySelector('button.leave')).toBeNull();
  });

  describe('Telegram channel post (Plan 34)', () => {
    const own = { ...game, gm: { ...game.gm, publicId: me.publicId }, showInChannel: true };
    const posted = { state: 'posted', url: 'https://t.me/nri_games/12' } as const;
    const closed = { ...own, status: 'cancelled', channelPost: posted } as const;
    const asGm = async (patch: object = {}) => {
      await open(me, (r) => r.flush({ ...own, ...patch }));
      http.expectOne('/api/games/7/members').flush([]);
      http.expectOne('/api/games/7/sessions').flush([]);
      flushNotesAndCalendar(true);
      await settle();
    };
    const block = () => el().querySelector<HTMLElement>('.channel-post');
    const remove = () => el().querySelector<HTMLButtonElement>('button.channel-remove');
    const key = (k: string) => `games.details.channelPost.state.${k}`;

    it('the GM sees the state with a safe link to the post; the config is asked for again', async () => {
      publicConfig.ensureLoaded.mockClear();
      await asGm({ channelPost: posted });
      expect(block()!.textContent).toContain(key('posted'));
      expect(block()!.classList).not.toContain('nri-alert');
      const a = block()!.querySelector<HTMLAnchorElement>('a')!;
      expect(a.href).toBe('https://t.me/nri_games/12');
      expect(a.rel).toContain('noopener');
      expect(a.target).toBe('_blank');
      expect(publicConfig.ensureLoaded).toHaveBeenCalled();
    });

    it('a failed update keeps the link and is an alert', async () => {
      await asGm({ channelPost: { ...posted, state: 'failed', reason: 'error' } });
      expect(block()!.textContent).toContain(key('failed.update'));
      expect(block()!.classList).toContain('nri-alert');
      expect(block()!.querySelector('a')!.href).toBe('https://t.me/nri_games/12');
    });

    it('waiting is a soft text without a link', async () => {
      await asGm({ channelPost: { state: 'pending', url: null } });
      expect(block()!.textContent).toContain(key('pending.other'));
      expect(block()!.classList).toContain('nri-muted');
      expect(block()!.querySelector('a')).toBeNull();
    });

    it('consent on but nothing posted: the reason', async () => {
      await asGm({ channelPost: null, freeSlots: 0 });
      expect(block()!.textContent).toContain(key('empty.full'));
    });

    it('consent on, nothing posted and no recruiting', async () => {
      await asGm({ channelPost: null, status: 'started' });
      expect(block()!.textContent).toContain(key('empty.notAccepting'));
    });

    it('the unknown outcome is shown with the consent off', async () => {
      await asGm({
        showInChannel: false,
        channelPost: { state: 'failed', reason: 'unknown', url: null },
      });
      expect(block()!.textContent).toContain(key('failed.unknownOff'));
    });

    it('nothing for the GM without the consent and a post', async () => {
      await asGm({ showInChannel: false, channelPost: null });
      expect(block()).toBeNull();
    });

    it('a stranger never sees the block even if the fields leak', async () => {
      await open(me, (r) => r.flush({ ...game, showInChannel: true, channelPost: posted }));
      expect(block()).toBeNull();
    });

    it('no «Remove» while the game can be edited', async () => {
      await asGm({ channelPost: posted });
      expect(remove()).toBeNull();
    });

    it('a closed game: «Remove» sends only the consent after a confirmation, then reloads', async () => {
      await asGm(closed);
      nextDialog(false);
      remove()!.click();
      await settle();
      expect(dialogOpen).toHaveBeenLastCalledWith(
        ConfirmDialog,
        expect.objectContaining({ restoreFocus: true }),
      );
      http.expectNone('/api/games/7');
      // Діалог вертає фокус на кнопку — вона не вимкнена.
      expect(remove()!.disabled).toBe(false);

      nextDialog(true);
      remove()!.click();
      await settle();
      const req = expectGame();
      expect(req.request.method).toBe('PATCH');
      expect(req.request.body).toEqual({ showInChannel: false });
      expect(remove()!.disabled).toBe(true);
      const after = { ...closed, showInChannel: false };
      req.flush(after);
      await settle();
      expectGame().flush({ ...after, channelPost: { ...posted, state: 'removing' } });
      await settle();
      await settle();
      expect(remove()).toBeNull();
      expect(block()!.textContent).toContain(key('removing.other'));
      const notice = el().querySelector<HTMLElement>('.notice-area')!;
      expect(notice.textContent).toContain('games.details.channelPost.removed');
      expect(document.activeElement).toBe(notice);
    });

    it('«Remove»: the button is enabled while the confirmation is open', async () => {
      await asGm(closed);
      const answer = new Subject<boolean>();
      dialogOpen.mockReturnValueOnce({ afterClosed: () => answer });
      remove()!.click();
      await settle();
      expect(remove()!.disabled).toBe(false);
      answer.next(false);
      await settle();
    });

    it('«Remove» refused: the error is shown and focused, the button works again', async () => {
      await asGm(closed);
      nextDialog(true);
      remove()!.click();
      await settle();
      expectGame().flush(
        { error: { code: 'GAME_INVALID_TRANSITION' } },
        { status: 409, statusText: 'Conflict' },
      );
      await settle();
      const notice = el().querySelector<HTMLElement>('.notice-area')!;
      expect(notice.textContent).toContain('errors.GAME_INVALID_TRANSITION');
      expect(document.activeElement).toBe(notice);
      expect(remove()!.disabled).toBe(false);
    });
  });

  describe('members and the GM', () => {
    const asMember = { ...game, viewer: { relation: 'member', applicationId: null } } as const;
    const flushMemberExtras = async (applications: unknown[] = []) => {
      http.expectOne('/api/games/7/members').flush([]);
      http.expectOne('/api/games/7/sessions').flush([]);
      http
        .expectOne('/api/me/applications/overview')
        .flush({ items: applications, more: {}, totals: {} });
      flushNotesAndCalendar(false);
      await settle();
    };

    it('a member sees the GM answers to their constraints', async () => {
      await open(me, (r) => r.flush(asMember));
      await flushMemberExtras([
        {
          ...application,
          id: 50,
          status: 'rejected',
          constraints: [{ id: 'x', text: 'Старе', response: null, comment: null }],
        },
        {
          ...application,
          status: 'approved',
          constraints: [
            { id: 'aaaaaaaa', text: 'Без павуків', response: 'partial', comment: 'Лише згадки' },
            { id: 'bbbbbbbb', text: 'До 22:00', response: null, comment: null },
          ],
        },
        { ...application, id: 60, gameId: 8, status: 'approved' },
      ]);
      const block = el().querySelector<HTMLElement>('.my-constraints')!;
      expect(block.textContent).toContain('Без павуків');
      expect(block.textContent).toContain('games.applications.constraintResponse.partial');
      expect(block.textContent).toContain('Лише згадки');
      expect(block.textContent).toContain('games.applications.constraintResponse.none');
      expect(block.textContent).not.toContain('Старе');
    });

    it('member layout: «about» collapsed right after the facts; «leave» is the last thing on the page', async () => {
      await open(me, (r) => r.flush(asMember));
      await flushMemberExtras();
      const about = el().querySelector<HTMLDetailsElement>('details.about')!;
      expect(about.open).toBe(false);
      expect(about.textContent).toContain('Детективна кампанія');
      const article = el().querySelector('article.game')!;
      const dl = article.querySelector('dl')!;
      const sessions = article.querySelector('nri-sessions-list')!;
      const follows = (a: Node, b: Node) =>
        !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
      expect(follows(dl, about)).toBe(true);
      expect(follows(about, sessions)).toBe(true);
      const leave = article.querySelector('.leave-zone button.leave')!;
      expect(article.lastElementChild!.contains(leave)).toBe(true);
      // Під назвою, біля «Поділитися», — уже немає.
      expect(el().querySelector('.actions button.leave, .head button.leave')).toBeNull();
    });

    it('a guest sees the description expanded, without the «about» toggle', async () => {
      await open(me, (r) => r.flush(game));
      await settle();
      expect(el().querySelector('details.about')).toBeNull();
      expect(el().querySelector('article.game')!.textContent).toContain('Детективна кампанія');
    });

    it('leave opens the dialog; after leaving the game reloads with a notice', async () => {
      await open(me, (r) => r.flush(asMember));
      await flushMemberExtras();
      nextDialog(undefined);
      el().querySelector<HTMLButtonElement>('button.leave')!.click();
      await settle();
      expect(dialogOpen).toHaveBeenCalledWith(
        LeaveDialog,
        expect.objectContaining({ data: { gameId: 7, title: game.title } }),
      );
      http.expectNone('/api/games/7');

      nextDialog(true);
      el().querySelector<HTMLButtonElement>('button.leave')!.click();
      await settle();
      expectGame().flush(game);
      await settle();
      await settle();
      expect(el().querySelector('.notice-area')!.textContent).toContain('games.details.left');
      expect(el().querySelector('nri-sessions-list')).toBeNull();
      expect(document.activeElement).toBe(el().querySelector('.notice-area'));
    });

    it('after leaving, «Rate members» appears without a page reload', async () => {
      await open(me, (r) => r.flush(asMember));
      await flushMemberExtras();
      http.expectOne(targetsUrl).flush(emptyTargets);
      await settle();
      expect(el().querySelector('a.rate-members-link')).toBeNull();

      nextDialog(true);
      el().querySelector<HTMLButtonElement>('button.leave')!.click();
      await settle();
      expectGame().flush({
        ...game,
        viewer: { relation: 'none', applicationId: null, wasMember: true },
      });
      await settle();
      http.expectOne(targetsUrl).flush({
        ...emptyTargets,
        targets: [
          {
            publicId: 'gggggggggg',
            nickname: 'Gandalf',
            avatarUrl: null,
            role: 'gm',
            state: 'open',
            closesAt: null,
          },
        ],
      });
      await settle();
      expect(el().querySelector('a.rate-members-link')!.getAttribute('href')).toBe('/games/7/rate');
    });

    it('a member sees the private and the shared notes', async () => {
      await open(me, (r) => r.flush(asMember));
      await flushMemberExtras();
      const notes = el().querySelector<HTMLElement>('.notes')!;
      expect(notes.querySelector<HTMLTextAreaElement>('nri-note-editor textarea')!.value).toBe(
        'Моє приватне',
      );
      expect(notes.querySelector('nri-shared-player-notes')).not.toBeNull();
    });

    it('the GM does not see the shared players note', async () => {
      await open(me, (r) => r.flush({ ...game, gm: { ...game.gm, publicId: me.publicId } }));
      http.expectOne('/api/games/7/members').flush([]);
      http.expectOne('/api/games/7/sessions').flush([]);
      flushNotesAndCalendar(true);
      await settle();
      expect(el().querySelector('.notes nri-note-editor')).not.toBeNull();
      expect(el().querySelector('nri-shared-player-notes')).toBeNull();
    });

    it('manual calendar mode: «add to my calendar» toggle pins the game', async () => {
      await open(me, (r) => r.flush(asMember));
      http.expectOne('/api/games/7/members').flush([]);
      http.expectOne('/api/games/7/sessions').flush([]);
      http.expectOne('/api/me/applications/overview').flush({ items: [], more: {}, totals: {} });
      flushNotesAndCalendar(false, false);
      await settle();
      http.expectOne('/api/me/calendar/pinned-games').flush({ gameIds: [] });
      await settle();
      const toggle = el().querySelector<HTMLButtonElement>('nri-calendar-pin button[role=switch]')!;
      expect(toggle.getAttribute('aria-checked')).toBe('false');
      toggle.click();
      await settle();
      const post = http.expectOne('/api/me/calendar/pinned-games/7');
      expect(post.request.method).toBe('POST');
      post.flush(null, { status: 204, statusText: 'No Content' });
      await settle();
    });

    it('a member of a finished game cannot leave', async () => {
      await open(me, (r) => r.flush({ ...asMember, status: 'finished' }));
      await flushMemberExtras();
      expect(el().querySelector('button.leave')).toBeNull();
    });

    it('GM of a oneshot: «convert to campaign» opens the rule dialog and reloads', async () => {
      const own = { ...game, kind: 'oneshot', recurrence: 'none', weekdays: [] } as const;
      await open(me, (r) => r.flush({ ...own, gm: { ...game.gm, publicId: me.publicId } }));
      http.expectOne('/api/games/7/members').flush([]);
      http.expectOne('/api/games/7/sessions').flush([]);
      flushNotesAndCalendar(true);
      await settle();
      expect(el().querySelector('button.change-schedule')).toBeNull();
      nextDialog({ ...own, kind: 'campaign' });
      el().querySelector<HTMLButtonElement>('button.convert')!.click();
      await settle();
      expect(dialogOpen).toHaveBeenCalledWith(
        ScheduleRuleDialog,
        expect.objectContaining({ data: expect.objectContaining({ mode: 'convert' }) }),
      );
      expectGame().flush({ ...own, kind: 'campaign', gm: { ...game.gm, publicId: me.publicId } });
      await settle();
      http.expectOne('/api/games/7/sessions').flush([]);
      await settle();
      await settle();
      expect(el().querySelector('.notice-area')!.textContent).toContain('games.details.converted');
      expect(el().querySelector('button.change-schedule')).not.toBeNull();
      // Кампанія — без «Зробити кампанією».
      expect(el().querySelector('button.make-campaign')).toBeNull();
    });

    it('План 68: GM of a running module without a next session sees «no next session» with actions', async () => {
      const own = {
        ...game,
        kind: 'module',
        status: 'started',
        nextSessionAt: null,
        gm: { ...game.gm, publicId: me.publicId },
      } as const;
      await open(me, (r) => r.flush(own));
      http.expectOne('/api/games/7/members').flush([]);
      http.expectOne('/api/games/7/sessions').flush([]);
      flushNotesAndCalendar(true);
      await settle();
      const box = el().querySelector<HTMLElement>('.no-next')!;
      expect(box.textContent).toContain('games.details.noNext.title');
      expect(box.querySelector('button.pick-time')).not.toBeNull();
      nextDialog(undefined);
      box.querySelector<HTMLButtonElement>('button.no-next-schedule')!.click();
      await settle();
      expect(dialogOpen).toHaveBeenCalledWith(
        ScheduleRuleDialog,
        expect.objectContaining({ data: expect.objectContaining({ mode: 'schedule' }) }),
      );
    });

    it('План 68: no banner with a session ahead, for a oneshot or for a player', async () => {
      const own = { ...game, kind: 'module', gm: { ...game.gm, publicId: me.publicId } } as const;
      await open(me, (r) => r.flush(own));
      http.expectOne('/api/games/7/members').flush([]);
      http.expectOne('/api/games/7/sessions').flush([]);
      flushNotesAndCalendar(true);
      await settle();
      expect(own.nextSessionAt).not.toBeNull();
      expect(el().querySelector('.no-next')).toBeNull();
    });

    it('План 69: «Сесія нуль» — GM of a recruiting module; not for a oneshot or a player', async () => {
      const own = {
        ...game,
        kind: 'module',
        status: 'recruiting',
        gm: { ...game.gm, publicId: me.publicId },
      } as const;
      await open(me, (r) => r.flush(own));
      http.expectOne('/api/games/7/members').flush([]);
      http.expectOne('/api/games/7/sessions').flush([]);
      flushNotesAndCalendar(true);
      await settle();
      const zero = el().querySelector<HTMLElement>('nri-session-zero')!;
      expect(zero.querySelector('details')!.open).toBe(false);
      expect(zero.querySelectorAll('li')).toHaveLength(6);
    });

    it('План 69: «Радий новачкам» next to the GM and the first-game link on a beginner game', async () => {
      await open(me, (r) =>
        r.flush({ ...game, experience: 'beginner', gmWelcomesNewcomers: true }),
      );
      await settle();
      expect(el().querySelector('p.gm nri-newcomers-badge')).not.toBeNull();
      expect(el().querySelector('a.first-game-link')!.getAttribute('href')).toBe(
        '/newcomers/first-game',
      );
      expect(el().querySelector('nri-session-zero')).toBeNull();
    });

    it('GM of a module: «make campaign» asks to confirm, POSTs the kind and reloads', async () => {
      const own = { ...game, kind: 'module', gm: { ...game.gm, publicId: me.publicId } } as const;
      await open(me, (r) => r.flush(own));
      http.expectOne('/api/games/7/members').flush([]);
      http.expectOne('/api/games/7/sessions').flush([]);
      flushNotesAndCalendar(true);
      await settle();
      expect(el().querySelector('button.convert')).toBeNull();
      nextDialog(true);
      el().querySelector<HTMLButtonElement>('button.make-campaign')!.click();
      await settle();
      expect(dialogOpen).toHaveBeenCalledWith(
        ConfirmDialog,
        expect.objectContaining({
          data: expect.objectContaining({ confirm: 'games.details.makeCampaign' }),
        }),
      );
      const req = http.expectOne('/api/games/7/kind');
      expect(req.request.method).toBe('POST');
      expect(req.request.body).toEqual({ kind: 'campaign' });
      req.flush({ ...own, kind: 'campaign' });
      await settle();
      expectGame().flush({ ...own, kind: 'campaign' });
      await settle();
      await settle();
      expect(el().querySelector('.notice-area')!.textContent).toContain(
        'games.details.madeCampaign',
      );
      expect(el().querySelector('button.make-campaign')).toBeNull();
    });
  });

  it('a non-member does not request the member list', async () => {
    await open(me, (r) => r.flush(game));
    http.expectNone('/api/games/7/members');
    expect(el().querySelector('nri-members-panel')).toBeNull();
  });

  it('restricted game: blurred view without details, even if they leak; guest gets a login link', async () => {
    await open(null, (r) =>
      r.flush({
        id: 7,
        title: 'Темна вежа',
        gm: game.gm,
        ageRating: '18+',
        restricted: true,
        description: 'SECRET DESCRIPTION',
        coverUrl: 'https://example.com/secret.png',
      }),
    );
    const text = el().textContent!;
    expect(text).toContain('Темна вежа');
    expect(text).toContain('games.restricted.18+');
    expect(text).not.toContain('SECRET DESCRIPTION');
    expect(el().querySelector('img')).toBeNull();
    expect(el().querySelector('a[href^="/login"]')).not.toBeNull();
  });

  it('404 shows "not found"', async () => {
    await open(null, (r) =>
      r.flush({ error: { code: 'NOT_FOUND' } }, { status: 404, statusText: 'Not Found' }),
    );
    expect(el().textContent).toContain('games.details.notFound');
  });

  it('sets per-game meta; GM name links to the profile', async () => {
    await open(me, (r) => r.flush(game));
    const meta = TestBed.inject(Meta);
    expect(TestBed.inject(Title).getTitle()).toContain('Туман над Дніпром');
    expect(meta.getTag("name='description'")?.content).toContain('Детективна кампанія');
    expect(meta.getTag("property='og:image'")?.content).toBe('https://example.com/cover.png');
    expect(meta.getTag("name='robots'")).toBeNull();
    expect(el().querySelector('a.gm-link')!.getAttribute('href')).toBe('/users/zzzzzzzzzz');
  });

  it('GM rating next to the GM name; "no rating yet" when null', async () => {
    await open(me, (r) => r.flush({ ...game, gmRating: 4.6 }));
    const rating = el().querySelector('header .gm nri-gm-rating .gm-rating')!;
    expect(rating.textContent).toContain('4,6');
    expect(rating.getAttribute('aria-label')).toBe('ratings.gmRating.aria');
    TestBed.resetTestingModule();
    await open(me, (r) => r.flush(game));
    expect(el().querySelector('header .gm .gm-rating')).toBeNull();
    expect(el().querySelector('header .gm')!.textContent).toContain('ratings.gmRating.none');
  });

  describe('clone', () => {
    const own = { ...game, gm: { ...game.gm, publicId: me.publicId } };
    const flushGmExtras = async () => {
      http.expectOne('/api/games/7/members').flush([]);
      http.expectOne('/api/games/7/sessions').flush([]);
      flushNotesAndCalendar(true);
      await settle();
    };
    const cloneButton = () => el().querySelector<HTMLButtonElement>('button.clone');

    it('only the GM sees (finished/cancelled too, not admin-closed) «Create a copy»', async () => {
      await open(me, (r) => r.flush(game));
      http.match('/api/games/7/members').forEach((r) => r.flush([]));
      http.match('/api/games/7/sessions').forEach((r) => r.flush([]));
      http
        .match('/api/me/applications/overview')
        .forEach((r) => r.flush({ items: [], more: {}, totals: {} }));
      http.match('/api/me/settings').forEach((r) => r.flush({ calendarAutoBusy: true }));
      http.match('/api/games/7/notes/shared').forEach((r) => r.flush({ pages: [] }));
      await settle();
      expect(cloneButton()).toBeNull();
      TestBed.resetTestingModule();
      for (const status of ['finished', 'cancelled'] as const) {
        await open(me, (r) => r.flush({ ...own, status, nextSessionAt: null }));
        await flushGmExtras();
        expect(cloneButton()).not.toBeNull();
        TestBed.resetTestingModule();
      }
      await open(me, (r) => r.flush({ ...own, status: 'cancelled', closedByAdmin: true }));
      await flushGmExtras();
      expect(cloneButton()).toBeNull();
      TestBed.resetTestingModule();
      await open(me, (r) => r.flush(own));
      await flushGmExtras();
      expect(cloneButton()!.textContent).toContain('games.actions.clone');
    });

    it('click → POST /clone, then the copy edit form opens', async () => {
      await open(me, (r) => r.flush(own));
      await flushGmExtras();
      cloneButton()!.click();
      await settle();
      http.expectOne({ method: 'POST', url: '/api/games/7/clone' }).flush({ ...own, id: 99 });
      await settle();
      await settle();
      expect(TestBed.inject(Router).url).toBe('/games/99/edit');
    });

    it('a rejected clone shows the error and stays on the page', async () => {
      await open(me, (r) => r.flush(own));
      await flushGmExtras();
      cloneButton()!.click();
      await settle();
      http
        .expectOne({ method: 'POST', url: '/api/games/7/clone' })
        .flush({ error: { code: 'GAME_CREATION_BLOCKED' } }, { status: 409, statusText: 'x' });
      await settle();
      expect(TestBed.inject(Router).url).toBe('/games/7');
      expect(el().querySelector('.notice-area')!.textContent).toContain(
        'errors.GAME_CREATION_BLOCKED',
      );
    });
  });

  describe('campaign pause', () => {
    const own = { ...game, gm: { ...game.gm, publicId: me.publicId } };
    const paused = {
      ...own,
      status: 'paused',
      nextSessionAt: null,
      pausedAt: '2026-11-20T08:00:00.000Z',
      pauseReason: 'illness',
      pauseNote: 'Застуда, до тижня',
    } as const;
    const flushGmExtras = async () => {
      http.expectOne('/api/games/7/members').flush([]);
      http.expectOne('/api/games/7/sessions').flush([]);
      flushNotesAndCalendar(true);
      await settle();
    };
    const flushMemberExtras = async () => {
      http.expectOne('/api/games/7/members').flush([]);
      http.expectOne('/api/games/7/sessions').flush([]);
      http.expectOne('/api/me/applications/overview').flush({ items: [], more: {}, totals: {} });
      flushNotesAndCalendar(false);
      await settle();
    };
    const button = (cls: string) => el().querySelector<HTMLButtonElement>(`button.${cls}`);
    const afterChange = async (dto: object) => {
      await settle();
      expectGame().flush(dto);
      await settle();
      http.expectOne('/api/games/7/sessions').flush([]);
      await settle();
      await settle();
    };

    it('GM of a running campaign: «pause» opens the reason dialog, then reloads the game and sessions', async () => {
      await open(me, (r) => r.flush(own));
      await flushGmExtras();
      expect(button('pause')!.textContent).toContain('games.actions.pause');
      nextDialog({ ...paused });
      button('pause')!.click();
      expect(dialogOpen).toHaveBeenCalledWith(
        PauseDialog,
        expect.objectContaining({
          data: expect.objectContaining({ gameId: 7, title: 'Туман над Дніпром' }),
        }),
      );
      await afterChange(paused);
      expect(el().querySelector('.notice-area')!.textContent).toContain('games.pause.done.pause');
      expect(button('pause')).toBeNull();
      expect(el().querySelector('.pause-panel')).not.toBeNull();
    });

    it('no «pause» for a member, a oneshot GM or a draft', async () => {
      await open(me, (r) =>
        r.flush({ ...game, viewer: { relation: 'member', applicationId: null } }),
      );
      await flushMemberExtras();
      expect(button('pause')).toBeNull();
      TestBed.resetTestingModule();
      await open(me, (r) => r.flush({ ...own, kind: 'oneshot', recurrence: 'none', weekdays: [] }));
      await flushGmExtras();
      expect(button('pause')).toBeNull();
      TestBed.resetTestingModule();
      await open(me, (r) => r.flush({ ...own, status: 'draft' }));
      expect(button('pause')).toBeNull();
    });

    it('paused, GM: panel with reason, note and date; resume / recruit / finish; no schedule change', async () => {
      await open(me, (r) => r.flush(paused));
      await flushGmExtras();
      const panel = el().querySelector<HTMLElement>('.pause-panel')!;
      expect(panel.textContent).toContain('games.pause.panel.title');
      expect(panel.textContent).toContain('games.pause.panel.reason');
      expect(panel.querySelector('.note')!.textContent).toContain('Застуда, до тижня');
      expect(panel.querySelector('.since')!.textContent).toContain('games.pause.panel.since');
      expect(el().querySelector('.badge[data-status="paused"]')!.textContent).toContain(
        'games.status.paused',
      );
      expect(button('change-schedule')).toBeNull();
      expect(button('pause')).toBeNull();
      // Нерозкладові поля редагуються й на паузі (розклад у формі вимкнено).
      expect(el().querySelector('a[href="/games/7/edit"]')).not.toBeNull();
      expect(button('resume')).not.toBeNull();
      expect(button('cancel')).not.toBeNull();
      expect(button('finish')).not.toBeNull();

      nextDialog({ ...own, status: 'started', showWhenFull: true, warning: 'BELOW_MIN_PLAYERS' });
      button('recruit')!.click();
      expect(dialogOpen).toHaveBeenCalledWith(
        ResumeDialog,
        expect.objectContaining({
          data: expect.objectContaining({
            recruit: true,
            firstStart: true,
            viewerTimezone: 'Europe/Kyiv',
            game: expect.objectContaining({ id: 7, weekdays: [1] }),
          }),
        }),
      );
      await afterChange({ ...own, status: 'started', showWhenFull: true });
      expect(el().querySelector('.notice-area')!.textContent).toContain(
        'games.pause.done.resumedBelowMin',
      );
      expect(el().querySelector('.pause-panel')).toBeNull();
    });

    it('paused, GM: a session played before the pause can still be finished', async () => {
      await open(me, (r) => r.flush(paused));
      http.expectOne('/api/games/7/members').flush([]);
      http.expectOne('/api/games/7/sessions').flush([
        {
          id: 70,
          gameId: 7,
          startsAt: '2026-11-19T17:00:00.000Z',
          durationMinutes: 180,
          startWindowMinutes: null,
          status: 'scheduled',
          origin: 'rule',
          rescheduled: false,
          cancelReason: null,
          summary: null,
          summarySentAt: null,
          doneAt: null,
          myRsvp: null,
          rsvpSummary: null,
          seen: 'seen',
          xCard: false,
        },
      ]);
      flushNotesAndCalendar(true);
      await settle();
      const actions = [...el().querySelectorAll('[data-session-id="70"] button[data-action]')].map(
        (b) => b.getAttribute('data-action'),
      );
      expect(actions).toEqual(['finish']);
    });

    it('paused, GM: «finish» asks for confirmation and POSTs finish', async () => {
      await open(me, (r) => r.flush(paused));
      await flushGmExtras();
      nextDialog(true);
      button('finish')!.click();
      await settle();
      expect(dialogOpen).toHaveBeenLastCalledWith(ConfirmDialog, expect.anything());
      const req = http.expectOne('/api/games/7/finish');
      expect(req.request.method).toBe('POST');
      req.flush({ ...own, status: 'finished' });
      await afterChange({ ...own, status: 'finished' });
      expect(el().querySelector('.notice-area')!.textContent).toContain('games.my.done.finish');
    });

    it('paused, GM: «cancel» uses the regular cancel confirmation and POSTs cancel', async () => {
      await open(me, (r) => r.flush(paused));
      await flushGmExtras();
      nextDialog(true);
      button('cancel')!.click();
      await settle();
      expect(dialogOpen).toHaveBeenLastCalledWith(
        ConfirmDialog,
        expect.objectContaining({
          data: expect.objectContaining({ title: 'games.confirm.cancel.title', danger: true }),
        }),
      );
      http.expectOne('/api/games/7/cancel').flush({ ...own, status: 'cancelled' });
      await afterChange({ ...own, status: 'cancelled' });
      expect(el().querySelector('.notice-area')!.textContent).toContain('games.my.done.cancel');
    });

    it('a running campaign is not cancelled by a stale pause action', async () => {
      await open(me, (r) => r.flush(own));
      await flushGmExtras();
      const page = harness.routeDebugElement!.componentInstance as {
        runPauseAction(a: 'cancel'): Promise<void>;
      };
      dialogOpen.mockClear();
      nextDialog(false);
      await page.runPauseAction('cancel');
      expect(dialogOpen).not.toHaveBeenCalled();
      http.expectNone('/api/games/7/cancel');
    });

    it('oneshot, GM: «Скасувати гру» in the sessions list asks for the game cancel confirmation and POSTs cancel', async () => {
      const oneshot = { ...own, kind: 'oneshot', recurrence: 'none', weekdays: [] } as const;
      await open(me, (r) => r.flush(oneshot));
      http.expectOne('/api/games/7/members').flush([]);
      http.expectOne('/api/games/7/sessions').flush([
        {
          id: 71,
          gameId: 7,
          startsAt: '2099-11-19T17:00:00.000Z',
          durationMinutes: 180,
          startWindowMinutes: null,
          status: 'scheduled',
          origin: 'rule',
          rescheduled: false,
          cancelReason: null,
          summary: null,
          summarySentAt: null,
          doneAt: null,
          myRsvp: null,
          rsvpSummary: null,
          seen: 'seen',
          xCard: false,
        },
      ]);
      flushNotesAndCalendar(true);
      await settle();
      const actions = [...el().querySelectorAll('[data-session-id="71"] button[data-action]')].map(
        (b) => b.getAttribute('data-action'),
      );
      expect(actions).toEqual(['alternatives', 'reschedule', 'cancelGame']);
      nextDialog(true);
      el()
        .querySelector<HTMLButtonElement>(
          '[data-session-id="71"] button[data-action="cancelGame"]',
        )!
        .click();
      await settle();
      expect(dialogOpen).toHaveBeenLastCalledWith(
        ConfirmDialog,
        expect.objectContaining({
          data: expect.objectContaining({ title: 'games.confirm.cancel.title', danger: true }),
        }),
      );
      http.expectOne('/api/games/7/cancel').flush({ ...oneshot, status: 'cancelled' });
      await afterChange({ ...oneshot, status: 'cancelled' });
      expect(el().querySelector('.notice-area')!.textContent).toContain('games.my.done.cancel');
    });

    it('paused, outsider: panel without the private reason, no apply button, a clear hint', async () => {
      const pub = { ...paused, pauseReason: undefined, pauseNote: undefined };
      await open(me, (r) => r.flush({ ...pub, gm: game.gm }));
      expect(el().querySelector('button.apply')).toBeNull();
      expect(el().querySelector('.apply-hint')!.textContent).toContain('games.details.pausedHint');
      const panel = el().querySelector<HTMLElement>('.pause-panel')!;
      expect(panel.textContent).toContain('games.pause.panel.title');
      expect(panel.querySelector('.reason')).toBeNull();
      expect(panel.querySelector('button')).toBeNull();
    });

    it('paused, guest: no login-to-apply link, the paused hint instead', async () => {
      await open(null, (r) => r.flush({ ...paused, gm: game.gm }));
      expect(el().querySelector('a.apply-login')).toBeNull();
      expect(el().querySelector('.apply-hint')!.textContent).toContain('games.details.pausedHint');
    });

    it('?action=recruit from the long-pause reminder opens the resume dialog for the GM once', async () => {
      await open(me, (r) => r.flush(paused), '/games/7?action=recruit');
      await flushGmExtras();
      await settle();
      expect(dialogOpen).toHaveBeenCalledTimes(1);
      expect(dialogOpen).toHaveBeenCalledWith(
        ResumeDialog,
        expect.objectContaining({ data: expect.objectContaining({ recruit: true }) }),
      );
    });

    it('the same ?action= quick link works again on the same page', async () => {
      await open(me, (r) => r.flush(paused), '/games/7?action=resume');
      await flushGmExtras();
      await settle();
      expect(dialogOpen).toHaveBeenCalledTimes(1);
      expect(harness.routeNativeElement).toBeTruthy();
      expect(TestBed.inject(Router).url).toBe('/games/7');
      await harness.navigateByUrl('/games/7?action=resume');
      await settle();
      await settle();
      expect(dialogOpen).toHaveBeenCalledTimes(2);
      expect(dialogOpen).toHaveBeenLastCalledWith(
        ResumeDialog,
        expect.objectContaining({ data: expect.objectContaining({ recruit: false }) }),
      );
    });

    it('a quick link for a campaign that is no longer paused shows a short notice', async () => {
      await open(me, (r) => r.flush(own), '/games/7?action=recruit');
      await flushGmExtras();
      await settle();
      expect(dialogOpen).not.toHaveBeenCalled();
      expect(el().querySelector('.notice-area')!.textContent).toContain('games.pause.linkStale');
      expect(TestBed.inject(Router).url).toBe('/games/7');
    });

    it('?action=… is ignored for a member', async () => {
      await open(
        me,
        (r) =>
          r.flush({ ...paused, gm: game.gm, viewer: { relation: 'member', applicationId: null } }),
        '/games/7?action=resume',
      );
      await flushMemberExtras();
      expect(dialogOpen).not.toHaveBeenCalled();
      expect(el().querySelector('.pause-panel')!.textContent).toContain(
        'games.pause.panel.memberHint',
      );
    });
  });

  describe('"Rate members" entry (final / leave ratings)', () => {
    const openTarget = {
      publicId: 'pppppppppp',
      nickname: 'Sam',
      avatarUrl: null,
      role: 'player_from_player',
      state: 'open',
      closesAt: null,
    };
    const rateLink = () => el().querySelector<HTMLAnchorElement>('a.rate-members-link');
    const flushTargets = async (targets: unknown[]) => {
      const req = http.expectOne(targetsUrl);
      expect(req.request.params.has('sessionId')).toBe(false);
      req.flush({ ...emptyTargets, targets });
      await settle();
    };

    it('a former member with open targets gets the link to the rate page', async () => {
      await open(me, (r) =>
        r.flush({ ...game, viewer: { relation: 'none', applicationId: null, wasMember: true } }),
      );
      await flushTargets([openTarget]);
      expect(rateLink()!.getAttribute('href')).toBe('/games/7/rate');
    });

    it('no link when everyone is rated or declined', async () => {
      await open(me, (r) =>
        r.flush({ ...game, viewer: { relation: 'none', applicationId: null, wasMember: true } }),
      );
      await flushTargets([{ ...openTarget, state: 'declined' }]);
      expect(rateLink()).toBeNull();
    });

    it('outsiders and guests do not request rating targets', async () => {
      await open(me, (r) => r.flush(game));
      http.expectNone(targetsUrl);
      expect(rateLink()).toBeNull();
    });
  });

  describe('a game hidden from the search', () => {
    const badge = () => el().querySelector('.badge.unlisted');

    it('is not indexed; an outsider sees no badge', async () => {
      await open(me, (r) => r.flush({ ...game, unlisted: true }));
      expect(TestBed.inject(Meta).getTag("name='robots'")?.content).toBe('noindex');
      expect(badge()).toBeNull();
    });

    it('the GM sees the badge, but no «players looking for a game»', async () => {
      const own = { ...game, gm: { ...game.gm, publicId: me.publicId } };
      for (const unlisted of [false, true]) {
        TestBed.resetTestingModule();
        await open(me, (r) => r.flush({ ...own, unlisted }));
        http.expectOne('/api/games/7/members').flush([]);
        http.expectOne('/api/games/7/sessions').flush([]);
        flushNotesAndCalendar(true);
        await settle();
        expect(badge() !== null).toBe(unlisted);
        expect(el().querySelector('.players-link') === null).toBe(unlisted);
      }
    });

    it('a member sees the badge', async () => {
      await open(me, (r) =>
        r.flush({
          ...game,
          unlisted: true,
          viewer: { relation: 'member', applicationId: null },
        }),
      );
      expect(badge()!.textContent).toContain('games.unlisted');
      http.expectOne('/api/games/7/members').flush([]);
      http.expectOne('/api/games/7/sessions').flush([]);
      http.expectOne('/api/me/applications/overview').flush({ items: [], more: {}, totals: {} });
      flushNotesAndCalendar(false);
      await settle();
    });
  });

  it('a recruiting indexed game puts one schema.org Event in <head>; an 18+ one does not', async () => {
    await open(me, (r) =>
      r.flush({ ...game, status: 'recruiting', nextSessionAt: '2026-12-20T17:00:00.000Z' }),
    );
    const ld = document.querySelectorAll('#nri-game-event-ld');
    expect(ld.length).toBe(1);
    expect(JSON.parse(ld[0]!.textContent!)).toMatchObject({ '@type': 'Event', name: game.title });
  });

  it('no Event markup for a game that is not indexed', async () => {
    await open(me, (r) =>
      r.flush({
        ...game,
        status: 'recruiting',
        ageRating: '18+',
        nextSessionAt: '2026-12-20T17:00:00.000Z',
      }),
    );
    expect(document.getElementById('nri-game-event-ld')).toBeNull();
  });

  it('an 18+ game is not indexed', async () => {
    await open(me, (r) => r.flush({ ...game, ageRating: '18+' }));
    expect(TestBed.inject(Meta).getTag("name='robots'")?.content).toBe('noindex');
  });

  describe('time zones', () => {
    afterEach(() => vi.restoreAllMocks());

    const nextSessionText = () => {
      const dts = [...el().querySelectorAll('dl.facts dt')];
      const dt = dts.find((d) => d.textContent!.includes('games.details.nextSession'))!;
      return dt.nextElementSibling!.textContent!;
    };

    it('guest in Warsaw: same time as the search card (browser zone, no label)', async () => {
      vi.spyOn(browserZone, 'get').mockReturnValue('Europe/Warsaw');
      await open(null, (r) => r.flush(game));
      expect(nextSessionText()).toContain('18:00');
      expect(nextSessionText()).not.toMatch(/GMT|CET|EET/);
    });

    it('weekly schedule is shown in the viewer zone, without a zone', async () => {
      vi.spyOn(browserZone, 'get').mockReturnValue('Europe/Warsaw');
      await open(null, (r) => r.flush(game));
      const tr = TestBed.inject(TranslateService);
      tr.setTranslation('uk', { games: { details: { scheduleAt: 'о {{time}}' } } }, true);
      tr.use('uk');
      await settle();
      expect(el().querySelector('.schedule-zone')!.textContent!.trim()).toBe('о 18:00');
    });

    it('a windowed rule: schedule «between … and …», next session as a range with «TBD»', async () => {
      vi.spyOn(browserZone, 'get').mockReturnValue('Europe/Warsaw');
      await open(null, (r) =>
        r.flush({ ...game, startWindowMinutes: 180, nextSessionWindowMinutes: 180 }),
      );
      const tr = TestBed.inject(TranslateService);
      tr.setTranslation(
        'uk',
        { games: { details: { scheduleWindow: 'між {{time}} і {{end}}' } } },
        true,
      );
      tr.use('uk');
      await settle();
      expect(el().querySelector('.schedule-zone')!.textContent!.trim()).toBe('між 18:00 і 21:00');
      expect(nextSessionText()).toContain('18:00–21:00');
      expect(nextSessionText()).toContain('sessions.window.approxBadge');
    });

    it('a rule window across midnight: «… next day» in the schedule', async () => {
      // 19:00 Київ + 6 год = 01:00 наступного дня.
      await open(me, (r) => r.flush({ ...game, startWindowMinutes: 360 }));
      expect(el().querySelector('.schedule-zone')!.textContent).toContain(
        'games.details.scheduleWindowNextDay',
      );
    });

    it('next session pinned at the window start: exact time, no «TBD» (window from the server)', async () => {
      await open(me, (r) =>
        r.flush({ ...game, startWindowMinutes: 180, nextSessionWindowMinutes: null }),
      );
      expect(nextSessionText()).toContain('19:00');
      expect(nextSessionText()).not.toContain('–');
      expect(nextSessionText()).not.toContain('sessions.window.approxBadge');
    });

    it('an individually windowed next session of an exact rule shows its own window', async () => {
      await open(me, (r) => r.flush({ ...game, nextSessionWindowMinutes: 60 }));
      expect(nextSessionText()).toContain('19:00–20:00');
      expect(nextSessionText()).toContain('sessions.window.approxBadge');
    });

    it('a draft without a start date: «date not set yet», weekdays without a time', async () => {
      await open(me, (r) => r.flush({ ...game, startsAt: null, nextSessionAt: null }));
      expect(nextSessionText()).toContain('games.noStartDate');
      expect(el().querySelector('.schedule-zone')).toBeNull();
    });

    it('signed-in viewer uses the account zone, not the browser', async () => {
      vi.spyOn(browserZone, 'get').mockReturnValue('Europe/Warsaw');
      await open(me, (r) => r.flush(game));
      expect(nextSessionText()).toContain('19:00');
      expect(nextSessionText()).not.toMatch(/GMT|EET/);
    });
  });
});
