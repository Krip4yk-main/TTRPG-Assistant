import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
  type TestRequest,
} from '@angular/common/http/testing';
import { MatDialog } from '@angular/material/dialog';
import { Router, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { provideTranslateService } from '@ngx-translate/core';
import { Subject, of } from 'rxjs';
import type {
  AvailabilityDto,
  CatalogDto,
  MeDto,
  SearchFiltersInput,
  SearchGameCardDto,
  SearchResultDto,
} from '@nri/shared';
import { LAST_CALENDAR_KEY, SPIN_MS, SearchPage, readLastCalendar } from './search-page';
import { AuthStore } from '../../../core/auth/auth.store';
import { SocketService } from '../../../core/realtime/socket.service';
import {
  isOptionSelected,
  openOptions,
  optionText,
  pickText,
  selectedText,
} from '../../../../testing/mat-select';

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
  contentWarnings: [{ id: 3, slug: 'violence' }],
};

const slots: AvailabilityDto = {
  timezone: 'Europe/Kyiv',
  slots: [{ weekday: 1, startMin: 1140, endMin: 1380 }],
  busyDates: [],
};

function card(id: number): SearchGameCardDto {
  return {
    id,
    title: `Гра ${id}`,
    summary: null,
    coverUrl: null,
    system: { id: 1, name: 'D&D 5e' },
    systemOther: null,
    genreId: 1,
    gm: { publicId: 'zzzzzzzzzz', nickname: 'Gandalf', avatarUrl: null },
    format: 'online',
    city: null,
    nextSessionAt: '2027-03-02T17:00:00.000Z',
    nextSessionWindowMinutes: null,
    timezone: 'Europe/Kyiv',
    freeSlots: 3,
    maxPlayers: 5,
    priceUah: null,
    ageRating: 'none',
    kind: 'oneshot',
    language: 'uk',
    sessionsEstimate: null,
    playStyles: [],
    status: 'recruiting',
    gmRating: null,
  };
}

describe('SearchPage', () => {
  let harness: RouterTestingHarness;
  let page: SearchPage;
  let http: HttpTestingController;
  let router: Router;

  const settle = async () => {
    harness.detectChanges();
    await harness.fixture.whenStable();
    harness.detectChanges();
  };
  const el = () => harness.routeNativeElement!;
  const expectSearch = (): TestRequest =>
    http.expectOne((r) => r.method === 'POST' && r.url === '/api/games/search');
  const body = (req: TestRequest) => req.request.body as SearchFiltersInput;
  const flush = async (req: TestRequest, res: SearchResultDto) => {
    req.flush(res);
    await settle();
  };
  const ids = () =>
    Array.from(el().querySelectorAll<HTMLElement>('[data-game-id]')).map((e) =>
      Number(e.dataset['gameId']),
    );
  const loadMore = () => el().querySelector<HTMLButtonElement>('button.load-more');

  async function setup(user: MeDto | null, url = '/', availability?: AvailabilityDto) {
    await TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([{ path: '', component: SearchPage }]),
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
    TestBed.inject(AuthStore).setMe(user);
    http = TestBed.inject(HttpTestingController);
    router = TestBed.inject(Router);
    harness = await RouterTestingHarness.create();
    page = await harness.navigateByUrl(url, SearchPage);
    await settle();
    http.expectOne('/api/catalog').flush(catalog);
    if (availability) {
      http
        .expectOne((r) => r.method === 'GET' && r.url === '/api/me/availability')
        .flush(availability);
    }
    await settle();
  }

  afterEach(() => http.verify());

  it('changing a filter updates the URL and restarts the search without a cursor', async () => {
    await setup(null);
    let req = expectSearch();
    expect(body(req).cursor).toBeUndefined();
    await flush(req, { items: [card(1), card(2)], nextCursor: 'c1' });

    loadMore()!.click();
    await settle();
    req = expectSearch();
    expect(body(req).cursor).toBe('c1');
    await flush(req, { items: [card(3)], nextCursor: 'c2' });
    expect(ids()).toEqual([1, 2, 3]);

    await pickText(
      el().querySelector<HTMLElement>('mat-select[name="format"]')!,
      'games.format.online',
      settle,
    );

    expect(router.url).toContain('format=online');
    req = expectSearch();
    expect(body(req).cursor).toBeUndefined();
    expect(body(req).format).toBe('online');
    await flush(req, { items: [card(9)], nextCursor: null });
    expect(ids()).toEqual([9]);
  });

  it('partner games sit after the first page of results, not under the endless list', async () => {
    await setup(null);
    const first = Array.from({ length: 20 }, (_, i) => card(i + 1));
    await flush(expectSearch(), { items: first, nextCursor: 'c1' });
    loadMore()!.click();
    await settle();
    await flush(expectSearch(), { items: [card(21), card(22)], nextCursor: null });

    expect(ids()).toEqual(Array.from({ length: 22 }, (_, i) => i + 1));
    const block = el().querySelector('nri-partner-games')!;
    const cardEl = (id: number) => el().querySelector(`[data-game-id="${id}"]`)!;
    expect(
      cardEl(20).compareDocumentPosition(block) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      block.compareDocumentPosition(cardEl(21)) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('a filter change keeps the previous cards until the answer, «Refresh» spins meanwhile; an error clears them', async () => {
    await setup(null);
    await flush(expectSearch(), { items: [card(1), card(2)], nextCursor: 'c1' });
    const grid = () => el().querySelector<HTMLElement>('ul.cards');
    const spin = () => el().querySelector('button.refresh mat-icon.spin');

    await pickText(
      el().querySelector<HTMLElement>('mat-select[name="format"]')!,
      'games.format.online',
      settle,
    );
    let req = expectSearch();
    expect(ids()).toEqual([1, 2]);
    expect(grid()!.getAttribute('aria-busy')).toBe('true');
    expect(spin()).not.toBeNull();
    expect(el().querySelector('button.refresh')!.getAttribute('aria-busy')).toBe('true');
    expect(el().querySelector('.live p.nri-muted[role="status"]')).toBeNull();
    expect(loadMore()).toBeNull();
    await flush(req, { items: [card(9)], nextCursor: null });
    expect(ids()).toEqual([9]);
    expect(grid()!.hasAttribute('aria-busy')).toBe(false);
    expect(el().querySelector('button.refresh')!.hasAttribute('aria-busy')).toBe(false);

    await pickText(
      el().querySelector<HTMLElement>('mat-select[name="format"]')!,
      'games.format.offline',
      settle,
    );
    req = expectSearch();
    req.flush(null, { status: 0, statusText: 'Network error' });
    await settle();
    expect(ids()).toEqual([]);
    expect(el().querySelector('.search-error button')).not.toBeNull();
  });

  it('«Refresh» repeats the same search from page 1 keeping the cards; the icon finishes its turn', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    try {
      await setup(null);
      await flush(expectSearch(), { items: [card(1)], nextCursor: 'c1' });
      await vi.advanceTimersByTimeAsync(SPIN_MS);
      await settle();
      const button = el().querySelector<HTMLButtonElement>('button.refresh')!;
      const spin = () => el().querySelector('button.refresh mat-icon.spin');
      expect(spin()).toBeNull();
      button.click();
      await settle();
      const req = expectSearch();
      expect(body(req).cursor).toBeUndefined();
      expect(ids()).toEqual([1]);
      expect(spin()).not.toBeNull();
      await vi.advanceTimersByTimeAsync(100);
      await flush(req, { items: [card(2)], nextCursor: null });
      expect(ids()).toEqual([2]);
      expect(spin()).not.toBeNull();
      await vi.advanceTimersByTimeAsync(SPIN_MS);
      await settle();
      expect(spin()).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('reads filters from the URL', async () => {
    await setup(null, '/?format=offline&city=Київ&systems=1&sort=newest&free=1');
    const b = body(expectSearch());
    expect(b).toMatchObject({
      format: 'offline',
      city: 'Київ',
      systemIds: [1],
      sort: 'newest',
      hasFreeSlots: true,
    });
  });

  describe('game masters', () => {
    const GMS = '/api/games/search/gms';
    const linked = async (url: string) => {
      await setup(null, url);
      const search = expectSearch();
      const labels = http.expectOne(GMS);
      return { search, labels };
    };
    const gm = { publicId: 'aaa', nickname: 'Gandalf', avatarUrl: null, rating: null, games: 0 };

    it('a link narrows the search; a vanished GM is removed with a notice', async () => {
      const { search, labels } = await linked('/?gms=aaa,bbb');
      expect(body(search).gmPublicIds).toEqual(['aaa', 'bbb']);
      await flush(search, { items: [], nextCursor: null });
      labels.flush({ items: [gm], nextCursor: null });
      await settle();
      expect(router.url).toBe('/?gms=aaa');
      const narrowed = expectSearch();
      expect(body(narrowed).gmPublicIds).toEqual(['aaa']);
      await flush(narrowed, { items: [], nextCursor: null });
      expect(el().querySelector('.gms-gone')!.textContent).toContain('search.gmsGone');
      expect(el().querySelector('.gms-gone')!.textContent).not.toContain('search.gmsGoneAll');
      expect(el().querySelector('[data-gm="aaa"] .no-games')).not.toBeNull();
    });

    it('the last one vanished: says that everyone is shown now', async () => {
      const { search, labels } = await linked('/?gms=bbb');
      await flush(search, { items: [], nextCursor: null });
      labels.flush({ items: [], nextCursor: null });
      await settle();
      expect(router.url).toBe('/');
      expect(el().querySelector('.gms-gone')!.textContent).toContain('search.gmsGoneAll');
      const all = expectSearch();
      expect(body(all).gmPublicIds).toBeUndefined();
      await flush(all, { items: [card(1)], nextCursor: null });
    });

    it('an old server rejects the filter: explained, can be dropped', async () => {
      const { search, labels } = await linked('/?gms=aaa');
      labels.flush({}, { status: 404, statusText: 'x' });
      search.flush(
        {
          error: {
            code: 'VALIDATION',
            details: [{ code: 'unrecognized_keys', keys: ['gmPublicIds'] }],
          },
        },
        { status: 400, statusText: 'x' },
      );
      await settle();
      expect(el().textContent).toContain('search.gmsUnsupported');
      el().querySelector<HTMLButtonElement>('button.drop-gms')!.click();
      await settle();
      expect(router.url).toBe('/');
      await flush(expectSearch(), { items: [card(1)], nextCursor: null });
      expect(ids()).toEqual([1]);
    });
  });

  describe('saved filters', () => {
    const opened = vi.fn();
    const choose = (chosen: SearchFiltersInput | undefined) => {
      opened.mockReset();
      opened.mockReturnValue({ afterClosed: () => of(chosen) });
      vi.spyOn(TestBed.inject(MatDialog), 'open').mockImplementation(opened);
    };
    const button = (cls: string) => el().querySelector<HTMLElement>(`button.${cls}`)!;

    it('a guest is asked to sign in and comes back to the same search', async () => {
      await setup(null, '/?format=online');
      await flush(expectSearch(), { items: [], nextCursor: null });
      expect(button('save-filter')).toBeNull();
      const link = el().querySelector<HTMLAnchorElement>('a.save-login')!;
      expect(link.getAttribute('href')).toBe(
        '/login?returnTo=%2F%3Fformat%3Donline%26view%3Dplayer',
      );
    });

    it('«view» of a guest survives a filter change', async () => {
      await setup(null, '/?sort=newest&view=player');
      await flush(expectSearch(), { items: [], nextCursor: null });
      await pickText(
        el().querySelector<HTMLElement>('mat-select[name="format"]')!,
        'games.format.online',
        settle,
      );
      expect(router.parseUrl(router.url).queryParams).toEqual({
        sort: 'newest',
        view: 'player',
        format: 'online',
      });
      await flush(expectSearch(), { items: [], nextCursor: null });
    });

    it('«save» gets the current request without a cursor', async () => {
      await setup(me, '/?format=online&cal=off', slots);
      await flush(expectSearch(), { items: [card(1)], nextCursor: 'c1' });
      choose(undefined);
      button('save-filter').click();
      await vi.waitFor(() => expect(opened).toHaveBeenCalled());
      const { data } = opened.mock.calls[0]![1] as { data: Record<string, unknown> };
      expect(data).toMatchObject({ focus: 'save', invalidDates: false });
      expect(data['current']).toMatchObject({ format: 'online', calendar: { mode: 'off' } });
      expect(data['current']).not.toHaveProperty('cursor');
    });

    it('applying replaces the whole URL state and its own calendar stays in memory', async () => {
      await setup(me, '/?format=online&city=Київ&cal=off', slots);
      await flush(expectSearch(), { items: [], nextCursor: null });
      const availability = { ...slots, busyDates: ['2027-01-01'] };
      choose({ kind: 'oneshot', calendar: { mode: 'custom', availability } });
      button('saved-filters').click();
      await vi.waitFor(() => expect(router.url).toBe('/?kind=oneshot'));
      await settle();
      const req = http
        .match((r) => r.url === '/api/games/search')
        .filter((r) => !r.cancelled)
        .at(-1)!;
      expect(body(req)).toMatchObject({
        kind: 'oneshot',
        calendar: { mode: 'custom', availability },
      });
      expect(body(req).format).toBeUndefined();
      http.match('/api/me/availability');
    });

    it('a chunk that fails to load is reported', async () => {
      await setup(me, '/?cal=off', slots);
      await flush(expectSearch(), { items: [], nextCursor: null });
      (page as unknown as { loadSavedDialog: unknown }).loadSavedDialog = () =>
        Promise.reject(new Error('chunk'));
      button('saved-filters').click();
      await vi.waitFor(async () => {
        await settle();
        expect(el().textContent).toContain('search.saved.openError');
      });
    });
  });

  it('sort by GM rating is offered and sent as sort=gm_rating', async () => {
    await setup(null, '/?sort=gm_rating');
    expect(body(expectSearch()).sort).toBe('gm_rating');
    const select = el().querySelector<HTMLElement>('mat-select[name="sort"]')!;
    expect(selectedText(select)).toContain('search.sort.gm_rating');
    const options = await openOptions(select, settle);
    const option = options.find((o) => optionText(o).includes('search.sort.gm_rating'))!;
    expect(isOptionSelected(option)).toBe(true);
  });

  it('load more appends items without duplicates', async () => {
    await setup(null);
    await flush(expectSearch(), { items: [card(1), card(2)], nextCursor: 'c1' });
    loadMore()!.click();
    await settle();
    await flush(expectSearch(), { items: [card(2), card(3)], nextCursor: null });
    expect(ids()).toEqual([1, 2, 3]);
    expect(loadMore()).toBeNull();
  });

  it('guest: calendar is off and the saved calendar is not requested', async () => {
    await setup(null);
    http.expectNone('/api/me/availability');
    expect(body(expectSearch()).calendar).toEqual({ mode: 'off', includePartial: false });
  });

  it('user with saved slots: calendar defaults to "mine"', async () => {
    await setup(me, '/', slots);
    expect(body(expectSearch()).calendar).toEqual({ mode: 'mine', includePartial: false });
  });

  it('user without slots: calendar defaults to "off"', async () => {
    await setup(me, '/', { ...slots, slots: [] });
    expect(body(expectSearch()).calendar?.mode).toBe('off');
  });

  describe('the last «calendar filter» choice is remembered in this browser', () => {
    afterEach(() => localStorage.removeItem(LAST_CALENDAR_KEY));

    it('a remembered «off» wins over the default «mine» when the URL says nothing', async () => {
      localStorage.setItem(LAST_CALENDAR_KEY, 'off');
      await setup(me, '/', slots);
      expect(body(expectSearch()).calendar?.mode).toBe('off');
    });

    it('the URL still wins over the remembered choice', async () => {
      localStorage.setItem(LAST_CALENDAR_KEY, 'off');
      await setup(me, '/?cal=mine', slots);
      expect(body(expectSearch()).calendar?.mode).toBe('mine');
    });

    it('garbage in storage is ignored', async () => {
      localStorage.setItem(LAST_CALENDAR_KEY, 'weird');
      expect(readLastCalendar()).toBeUndefined();
    });
  });

  it('cal=off in the URL overrides the default', async () => {
    await setup(me, '/?cal=off', slots);
    expect(body(expectSearch()).calendar?.mode).toBe('off');
  });

  it('the "partially fitting" toggle is sent with the calendar', async () => {
    await setup(me, '/?partial=1', slots);
    expect(body(expectSearch()).calendar).toEqual({ mode: 'mine', includePartial: true });
  });

  it('unmarked time: the toggle shows the default until the user decides', async () => {
    const toggle = () =>
      el().querySelector<HTMLButtonElement>('mat-slide-toggle.unmarked button[role=switch]')!;
    const on = () => toggle().getAttribute('aria-checked');
    await setup(me, '/', slots);
    expect(body(expectSearch()).calendar).not.toHaveProperty('includeUnmarked');
    expect(on()).toBe('false');
    toggle().click();
    await settle();
    expect(router.url).toBe('/?unmarked=1');
    expect(body(expectSearch()).calendar).toMatchObject({ mode: 'mine', includeUnmarked: true });
    expect(on()).toBe('true');
  });

  it('only busy time or a connected calendar: «mine» by default, unmarked time on', async () => {
    const on = () =>
      el()
        .querySelector('mat-slide-toggle.unmarked button[role=switch]')!
        .getAttribute('aria-checked');
    await setup(me, '/', { ...slots, slots: [], busySlots: slots.slots });
    expect(body(expectSearch()).calendar).toEqual({ mode: 'mine', includePartial: false });
    expect(on()).toBe('true');
    TestBed.resetTestingModule();
    await setup(me, '/?unmarked=0', { ...slots, slots: [], imported: true });
    expect(body(expectSearch()).calendar).toMatchObject({ mode: 'mine', includeUnmarked: false });
    expect(on()).toBe('false');
  });

  it('a custom calendar is sent with the search and never saved', async () => {
    await setup(me, '/', slots);
    await flush(expectSearch(), { items: [card(1)], nextCursor: null });
    const custom: AvailabilityDto = {
      timezone: 'Europe/Kyiv',
      slots: [{ weekday: 5, startMin: 600, endMin: 1200 }],
      busyDates: [],
    };
    page.useCustomCalendar(custom);
    await settle();
    const req = expectSearch();
    expect(body(req).calendar).toEqual({
      mode: 'custom',
      availability: custom,
      includePartial: false,
    });
    expect(body(req).cursor).toBeUndefined();
    await flush(req, { items: [], nextCursor: null });
    http.expectNone((r) => r.method === 'PUT' && r.url === '/api/me/availability');
    expect(router.url).toBe('/');
  });

  it('"change for this search" opens the editor, applies without saving, reset returns to mine', async () => {
    await setup(me, '/?cal=off', slots);
    await flush(expectSearch(), { items: [card(1)], nextCursor: null });

    await pickText(
      el().querySelector<HTMLElement>('mat-select[name=calendar]')!,
      'search.filters.calendar.custom',
      settle,
    );
    // Редактор стартує з копії збереженого календаря — без нового GET.
    const editor = el().querySelector('nri-availability-editor')!;
    expect(editor).not.toBeNull();
    expect(editor.querySelector('[data-day="1"][data-cell="38"]')!.getAttribute('data-mark')).toBe(
      'free',
    );
    let req = expectSearch();
    expect(body(req).calendar).toEqual({
      mode: 'custom',
      availability: { ...slots, busySlots: [] },
      includePartial: false,
    });
    await flush(req, { items: [], nextCursor: null });

    // Додаємо суботу 10:00–10:30 і застосовуємо.
    const sat = editor.querySelector<HTMLElement>('[data-day="5"][data-cell="20"]')!;
    sat.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
    document.dispatchEvent(new MouseEvent('pointerup', { bubbles: true }));
    await settle();
    editor.querySelector<HTMLButtonElement>('button.apply')!.click();
    await settle();
    req = expectSearch();
    expect(body(req).calendar).toMatchObject({
      mode: 'custom',
      availability: {
        slots: [
          { weekday: 1, startMin: 1140, endMin: 1380 },
          { weekday: 5, startMin: 600, endMin: 630 },
        ],
      },
    });
    await flush(req, { items: [], nextCursor: null });
    expect(router.url).toBe('/?cal=off');

    el().querySelector<HTMLButtonElement>('button.custom-reset')!.click();
    await settle();
    expect(el().querySelector('nri-availability-editor')).toBeNull();
    expect(router.url).toBe('/');
    expect(body(expectSearch()).calendar?.mode).toBe('mine');
    http.expectNone((r) => r.method === 'PUT');
  });

  it('refetches the saved calendar only when the user id changes', async () => {
    await setup(me, '/', slots);
    await flush(expectSearch(), { items: [card(1)], nextCursor: null });
    const auth = TestBed.inject(AuthStore);

    // Той самий користувач (оновлений профіль) — без нового GET.
    auth.setMe({ ...me, nickname: 'Frodo2' });
    await settle();
    http.expectNone('/api/me/availability');

    // Інший користувач — hasCalendar скидається, календар запитується знову.
    auth.setMe({ ...me, id: 2, publicId: 'qqqqqqqqqq' });
    await settle();
    http.expectNone((r) => r.url === '/api/games/search');
    http.expectOne('/api/me/availability').flush({ ...slots, slots: [] });
    await settle();
    expect(body(expectSearch()).calendar?.mode).toBe('off');
  });

  it('an invalid cursor silently restarts from page 1', async () => {
    await setup(null);
    await flush(expectSearch(), { items: [card(1)], nextCursor: 'stale' });
    loadMore()!.click();
    await settle();
    expectSearch().flush(
      { error: { code: 'VALIDATION', details: { reason: 'INVALID_CURSOR' } } },
      { status: 400, statusText: 'Bad Request' },
    );
    await settle();
    const req = expectSearch();
    expect(body(req).cursor).toBeUndefined();
    await flush(req, { items: [card(1), card(2)], nextCursor: null });
    expect(ids()).toEqual([1, 2]);
    expect(el().querySelector('[role="alert"]')).toBeNull();
  });

  it('empty pages with a cursor keep fetching, then offer "load more"', async () => {
    await setup(null);
    await flush(expectSearch(), { items: [], nextCursor: 'c1' });
    let req = expectSearch();
    expect(body(req).cursor).toBe('c1');
    await flush(req, { items: [], nextCursor: 'c2' });
    req = expectSearch();
    expect(body(req).cursor).toBe('c2');
    await flush(req, { items: [], nextCursor: 'c3' });
    http.expectNone('/api/games/search');
    expect(loadMore()).not.toBeNull();
    expect(el().textContent).not.toContain('search.empty.title');
  });

  it('marks its layout with the theme-agnostic hooks (board page, panel, card grid)', async () => {
    // Дизайни стилізують гачки, а не класи сторінки (див. styles.less).
    await setup(null);
    await flush(expectSearch(), { items: [card(1)], nextCursor: null });
    expect(el().querySelector('.nri-page.nri-board')).not.toBeNull();
    expect(el().querySelector('.nri-board .nri-panel')).not.toBeNull();
    expect(el().querySelectorAll('.nri-card-grid > li')).toHaveLength(1);
    // Назва гри — під h2 «Результати пошуку».
    expect(el().querySelector('.nri-card-grid h3')).not.toBeNull();
    expect(el().querySelector('.nri-card-grid h2')).toBeNull();
  });

  it('shows the empty state when nothing is found', async () => {
    await setup(null);
    await flush(expectSearch(), { items: [], nextCursor: null });
    expect(el().textContent).toContain('search.empty.title');
    // Гість: вхід із поверненням до «Шукаю гру».
    const link = el().querySelector<HTMLAnchorElement>('.empty-looking')!;
    const url = new URL(link.href);
    expect(url.pathname).toBe('/login');
    expect([...url.searchParams.values()]).toContain('/looking');
  });

  it('the empty state leads a signed-in player straight to the request form', async () => {
    await setup(me, '/', slots);
    await flush(expectSearch(), { items: [], nextCursor: null });
    expect(el().querySelector('.empty-looking')!.getAttribute('href')).toBe('/looking');
  });

  it('a network error shows a retry button that repeats the search', async () => {
    await setup(null);
    expectSearch().flush(null, { status: 0, statusText: 'Network error' });
    await settle();
    expect(el().querySelector('.search-error')!.textContent).toContain('search.errorOffline');
    const retry = el().querySelector<HTMLButtonElement>('.search-error button')!;
    expect(retry).not.toBeNull();
    retry.click();
    await settle();
    await flush(expectSearch(), { items: [card(1)], nextCursor: null });
    expect(ids()).toEqual([1]);
  });

  it('a server error (500) does not tell to check the connection', async () => {
    await setup(null);
    expectSearch().flush(
      { error: { code: 'INTERNAL' } },
      { status: 500, statusText: 'Internal Server Error' },
    );
    await settle();
    const text = el().querySelector('.search-error')!.textContent!;
    expect(text).toContain('search.error');
    expect(text).not.toContain('search.errorOffline');
  });
});
