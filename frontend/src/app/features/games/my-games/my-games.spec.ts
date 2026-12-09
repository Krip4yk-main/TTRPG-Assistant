import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { MatDialog } from '@angular/material/dialog';
import { provideTranslateService } from '@ngx-translate/core';
import { of, Subject } from 'rxjs';
import type { MeDto, MyGameCardDto } from '@nri/shared';
import { MyGames } from './my-games';
import { PauseDialog } from '../pause/pause-dialog';
import { ResumeDialog } from '../pause/resume-dialog';
import { PinTimeDialog } from '../../scheduling/pin-time-dialog/pin-time-dialog';
import { AuthStore } from '../../../core/auth/auth.store';
import { SocketService } from '../../../core/realtime/socket.service';
import { ViewModeStore } from '../../../core/view-mode/view-mode.store';
import { ViewsService } from '../../../core/views/views.service';
import { provideThemeSlots } from '../../../theming/theme-testing';
import { SCENE_SLOTS } from '../../../theming/themes/scene/slots';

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

function card(id: number, status: MyGameCardDto['status']): MyGameCardDto {
  return {
    id,
    title: `Гра ${id}`,
    summary: null,
    coverUrl: null,
    system: { id: 1, name: 'D&D 5e' },
    systemOther: null,
    genreId: 1,
    gm: { publicId: 'abcdefghjk', nickname: 'Gandalf', avatarUrl: null },
    format: 'online',
    city: null,
    nextSessionAt: '2027-03-02T17:00:00.000Z',
    nextSessionWindowMinutes: null,
    startsAt: '2027-03-02T17:00:00.000Z',
    timezone: 'Europe/Kyiv',
    freeSlots: 4,
    maxPlayers: 5,
    priceUah: null,
    ageRating: 'none',
    kind: 'oneshot',
    language: 'uk',
    sessionsEstimate: null,
    playStyles: [],
    status,
    gmRating: null,
    minPlayers: 2,
    memberCount: 1,
    pendingApplications: 0,
    seen: 'seen',
    staleness: 'ok',
    suspicious: false,
  };
}

describe('MyGames', () => {
  let fixture: ComponentFixture<MyGames>;
  let http: HttpTestingController;
  let el: HTMLElement;
  const open = vi.fn();

  const settle = async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };
  const article = (id: number) => el.querySelector<HTMLElement>(`[data-game-id="${id}"]`)!;
  const actions = (id: number) =>
    Array.from(article(id).querySelectorAll<HTMLElement>('.actions [data-action]')).map(
      (b) => b.dataset['action'],
    );

  beforeEach(async () => {
    open.mockReset();
    await TestBed.configureTestingModule({
      imports: [MyGames],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        provideTranslateService(),
        { provide: MatDialog, useValue: { open } },
        // Рядки малює слот `my-game-item` родини сцени.
        provideThemeSlots(SCENE_SLOTS),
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
    }).compileComponents();
    TestBed.inject(AuthStore).setMe(me);
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(MyGames);
    el = fixture.nativeElement as HTMLElement;
    await settle();
    http.expectOne('/api/games/mine/overview').flush({
      more: { finished: 4 },
      totals: { finished: 3 },
      items: [
        card(1, 'draft'),
        { ...card(2, 'recruiting'), pendingApplications: 3 },
        { ...card(3, 'started'), memberCount: 2, seen: 'updated' },
        card(4, 'finished'),
        { ...card(5, 'recruiting'), memberCount: 2 },
        { ...card(6, 'recruiting'), staleness: 'stale' },
        { ...card(7, 'started'), staleness: 'dead', suspicious: true },
        { ...card(8, 'started'), suspicious: true },
      ],
    });
    await settle();
  });

  afterEach(() => {
    // Позначення переглянутим — відкладене; надсилаємо чергу, щоб не текло між тестами.
    TestBed.inject(ViewsService).flush();
    http.match('/api/me/views').forEach((r) => r.flush(null));
    http.verify();
  });
  it('finished games come page by page from the server; the count is the full one', async () => {
    const group = () => el.querySelector<HTMLElement>('section.group[data-status="finished"]')!;
    expect(group().querySelector('.count')!.textContent).toContain('3');
    group().querySelector<HTMLButtonElement>('nri-load-more button')!.click();
    const req = http.expectOne(
      (r) => r.url === '/api/games/mine/history' && r.params.get('before') === '4',
    );
    expect(req.request.params.get('status')).toBe('finished');
    req.flush({
      items: [card(3, 'finished'), card(2, 'finished')].map((c, i) => ({ ...c, id: 40 - i })),
      nextCursor: null,
    });
    await settle();
    expect(group().querySelectorAll('li')).toHaveLength(3);
    expect(group().querySelector('nri-load-more')).toBeNull();
  });

  it('shows the «updated» badge and marks the game viewed', () => {
    expect(article(3).querySelector('.nri-seen-badge')!.textContent).toContain(
      'live.badge.updated',
    );
    expect(article(2).querySelector('.nri-seen-badge')).toBeNull();
    TestBed.inject(ViewsService).flush();
    const req = http.expectOne('/api/me/views');
    expect(req.request.body).toEqual({ entityType: 'game', ids: [3] });
    req.flush(null);
  });

  it('seats follow «Вид гравця / Вид майстра»: taken for players, free for GMs', async () => {
    const store = TestBed.inject(ViewModeStore);
    store.setMode('player');
    await settle();
    expect(article(1).textContent).toContain('search.card.seatsTaken');
    store.setMode('gm');
    await settle();
    expect(article(1).textContent).toContain('search.card.seatsFree');
    expect(article(1).textContent).not.toContain('search.card.seatsTaken');
    store.setMode('player');
  });

  it('marks its layout with the theme-agnostic hooks (board page, card grid)', () => {
    // Дизайни стилізують гачки, а не класи сторінки (див. styles.less).
    expect(el.querySelector('.nri-page.nri-board')).not.toBeNull();
    expect(el.querySelectorAll('.nri-card-grid > li')).toHaveLength(8);
  });

  it('groups games by status — current first — with a quick-jump bar (like «Мої заявки»)', () => {
    const groups = [...el.querySelectorAll('section.group')].map((g) =>
      g.getAttribute('data-status'),
    );
    expect(groups).toEqual(['started', 'recruiting', 'draft', 'finished']);
    const jumps = [...el.querySelectorAll<HTMLButtonElement>('nav.group-nav button.group-jump')];
    expect(jumps.map((b) => b.getAttribute('data-status'))).toEqual(groups);
    expect(jumps[0]!.textContent).toContain('games.my.group.started');
    expect(jumps[0]!.querySelector('.count')!.textContent).toBe('3');
    expect(el.querySelector('section[data-status="recruiting"] h2')!.id).toBe(
      'my-games-recruiting',
    );
  });

  it('renders cards with a status badge and status-specific actions', () => {
    expect(article(1).querySelector('.status')!.textContent).toContain('games.status.draft');
    expect(actions(1)).toEqual(['publish', 'edit', 'cancel']);
    expect(actions(2)).toEqual(['start', 'edit', 'cancel']);
    expect(actions(3)).toEqual(['edit', 'finish', 'cancel']);
    expect(actions(4)).toEqual([]);
  });

  it('публікацію відхилено через текст: назва поля й посилання до нього', async () => {
    open.mockReturnValueOnce({ afterClosed: () => of(true) });
    article(1).querySelector<HTMLButtonElement>('[data-action="publish"]')!.click();
    await settle();
    http
      .expectOne('/api/games/1/publish')
      .flush(
        { error: { code: 'TEXT_LANGUAGE', details: { field: 'requirements' } } },
        { status: 422, statusText: 'X' },
      );
    await settle();
    const msg = el.querySelector('.nri-alert')!;
    expect(msg.textContent).toContain('games.my.textLanguage');
    expect(msg.querySelector('a')!.getAttribute('href')).toBe('/games/1/edit#requirements');
  });

  it('cancel asks for confirmation and only then POSTs', async () => {
    open.mockReturnValueOnce({ afterClosed: () => of(false) });
    article(2).querySelector<HTMLButtonElement>('[data-action="cancel"]')!.click();
    await settle();
    expect(open).toHaveBeenCalledTimes(1);
    http.expectNone('/api/games/2/cancel');

    open.mockReturnValueOnce({ afterClosed: () => of(true) });
    article(2).querySelector<HTMLButtonElement>('[data-action="cancel"]')!.click();
    await settle();
    const req = http.expectOne('/api/games/2/cancel');
    expect(req.request.method).toBe('POST');
    req.flush({ ...card(2, 'cancelled'), status: 'cancelled' });
    await settle();
    expect(article(2).querySelector('.status')!.textContent).toContain('games.status.cancelled');
    expect(actions(2)).toEqual([]);
    // Лічильники картки (учасники, нові заявки) беремо з сервера після переходу.
    http
      .expectOne('/api/games/mine/overview')
      .flush({ items: [card(2, 'cancelled')], more: {}, totals: {} });
    await settle();
    expect(article(2).querySelector('.pending-count')).toBeNull();
    expect(article(1)).toBeNull();
  });

  it('a failed transition shows the translated error', async () => {
    open.mockReturnValueOnce({ afterClosed: () => of(true) });
    article(1).querySelector<HTMLButtonElement>('[data-action="publish"]')!.click();
    await settle();
    http
      .expectOne('/api/games/1/publish')
      .flush({ error: { code: 'GAME_IN_PAST' } }, { status: 422, statusText: 'Unprocessable' });
    await settle();
    expect(el.textContent).toContain('errors.GAME_IN_PAST');
  });

  it('shows the number of new applications with a link to the applications page', () => {
    const link = article(2).querySelector<HTMLAnchorElement>('a.applications-link')!;
    expect(link.getAttribute('href')).toBe('/games/2/applications');
    expect(link.textContent).toContain('games.my.applications');
    expect(article(2).querySelector('.pending-count')!.getAttribute('data-count')).toBe('3');
    // Чернетка заявок не приймає — посилання немає; без нових заявок — без лічильника.
    expect(article(1).querySelector('a.applications-link')).toBeNull();
    expect(article(3).querySelector('.pending-count')).toBeNull();
  });

  it('start below the minimum asks «start anyway?» before calling the API', async () => {
    open.mockReturnValueOnce({ afterClosed: () => of(false) });
    article(2).querySelector<HTMLButtonElement>('[data-action="start"]')!.click();
    await settle();
    expect(open.mock.calls[0]![1].data).toMatchObject({
      title: 'games.confirm.startBelowMin.title',
      text: 'games.confirm.startBelowMin.text',
    });
    http.expectNone('/api/games/2/start');
  });

  it('start with enough members uses the regular confirmation', async () => {
    open.mockReturnValueOnce({ afterClosed: () => of(true) });
    article(5).querySelector<HTMLButtonElement>('[data-action="start"]')!.click();
    await settle();
    expect(open.mock.calls[0]![1].data.title).toBe('games.confirm.start.title');
    http
      .expectOne('/api/games/5/start')
      .flush({ ...card(5, 'started'), status: 'started', nextSessionWindowMinutes: 90 });
    await settle();
    expect(el.textContent).toContain('games.my.done.start');
    // Картка оновлюється з відповіді переходу разом із вікном найближчої сесії.
    const patched = fixture.componentInstance['games']()!.find((g) => g.id === 5)!;
    expect(patched).toMatchObject({ status: 'started', nextSessionWindowMinutes: 90 });
    http
      .expectOne('/api/games/mine/overview')
      .flush({ items: [{ ...card(5, 'started'), memberCount: 2 }], more: {}, totals: {} });
    await settle();
  });

  it('start refused for an approximate session time offers «pin time» for that session', async () => {
    open.mockReturnValueOnce({ afterClosed: () => of(true) });
    article(5).querySelector<HTMLButtonElement>('[data-action="start"]')!.click();
    await settle();
    http
      .expectOne('/api/games/5/start')
      .flush(
        { error: { code: 'SESSION_TIME_APPROXIMATE', details: { sessionId: 77 } } },
        { status: 409, statusText: 'Conflict' },
      );
    await settle();
    expect(el.textContent).toContain('games.my.timeApproximate.start');
    open.mockReturnValueOnce({ afterClosed: () => of({ id: 77, startWindowMinutes: null }) });
    el.querySelector<HTMLButtonElement>('button.pin-time')!.click();
    await vi.waitFor(() => expect(open).toHaveBeenCalledTimes(2));
    expect(open.mock.calls[1]![0]).toBe(PinTimeDialog);
    expect(open.mock.calls[1]![1].data).toEqual({ sessionId: 77, viewerTimezone: 'Europe/Kyiv' });
    await vi.waitFor(() => expect(el.textContent).toContain('games.my.pinned.start'));
    http
      .expectOne('/api/games/mine/overview')
      .flush({ items: [{ ...card(5, 'recruiting'), memberCount: 2 }], more: {}, totals: {} });
    await settle();
  });

  it('an approximate next session reads «… · time TBD» on the card', async () => {
    fixture.componentInstance['games'].update((list) =>
      list!.map((g) => (g.id === 2 ? { ...g, nextSessionWindowMinutes: 120 } : g)),
    );
    await settle();
    expect(article(2).textContent).toContain('games.approxTime');
    expect(article(5).textContent).not.toContain('games.approxTime');
  });

  describe('«dead» games flags', () => {
    const flags = (id: number) =>
      Array.from(article(id).querySelectorAll<HTMLElement>('.dead-flag')).map(
        (f) => f.dataset['flag'],
      );

    it('shows badges with short explanations; no flags on a regular game', () => {
      expect(flags(2)).toEqual([]);
      expect(flags(6)).toEqual(['stale']);
      expect(flags(7)).toEqual(['dead', 'suspicious']);
      expect(flags(8)).toEqual(['suspicious']);
      const dead = article(7).querySelector('[data-flag="dead"]')!;
      expect(dead.textContent).toContain('games.dead.badge.dead');
      expect(dead.textContent).toContain('games.dead.explain.dead');
      expect(article(6).textContent).toContain('games.dead.badge.stale');
      expect(article(8).textContent).toContain('games.dead.explain.suspicious');
    });

    it('«all ok» and «close» are offered for stale and dead games only', () => {
      expect(actions(6)).toEqual(['still-alive', 'edit', 'start', 'close-dead', 'cancel']);
      expect(actions(7)).toEqual(['still-alive', 'edit', 'close-dead', 'finish', 'cancel']);
      expect(actions(8)).toEqual(['edit', 'finish', 'cancel']);
      expect(actions(2)).toEqual(['start', 'edit', 'cancel']);
    });

    it('«all ok» clears the dead flag and says when it may return', async () => {
      article(7).querySelector<HTMLButtonElement>('[data-action="still-alive"]')!.click();
      await settle();
      const req = http.expectOne('/api/games/7/still-alive');
      expect(req.request.method).toBe('POST');
      req.flush({
        id: 7,
        title: 'Гра 7',
        status: 'started',
        state: 'ok',
        suspicious: true,
        lastActivityAt: null,
        deadAt: null,
        suspiciousAt: '2026-11-20T04:00:00.000Z',
      });
      await settle();
      expect(flags(7)).toEqual(['suspicious']);
      expect(actions(7)).toEqual(['edit', 'finish', 'cancel']);
      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(el.textContent).toContain('games.dead.done.stillAlive');
      });
    });

    it('«close» asks for confirmation first, then closes the game', async () => {
      open.mockReturnValueOnce({ afterClosed: () => of(false) });
      article(7).querySelector<HTMLButtonElement>('[data-action="close-dead"]')!.click();
      await settle();
      expect(open.mock.calls[0]![1].data).toMatchObject({
        title: 'games.dead.closeConfirm.title',
        note: 'games.dead.closeConfirm.started',
        danger: true,
      });
      http.expectNone('/api/games/7/close-dead');

      open.mockReturnValueOnce({ afterClosed: () => of(true) });
      article(7).querySelector<HTMLButtonElement>('[data-action="close-dead"]')!.click();
      await settle();
      http
        .expectOne('/api/games/7/close-dead')
        .flush({ ...card(7, 'finished'), status: 'finished', nextSessionAt: null });
      await settle();
      expect(article(7).querySelector('.status')!.textContent).toContain('games.status.finished');
      expect(flags(7)).toEqual([]);
      http
        .expectOne('/api/games/mine/overview')
        .flush({ items: [card(7, 'finished')], more: {}, totals: {} });
      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(el.textContent).toContain('games.dead.done.close');
      });
    });

    it('a 409 shows the error and reloads the cards', async () => {
      article(6).querySelector<HTMLButtonElement>('[data-action="still-alive"]')!.click();
      await settle();
      http
        .expectOne('/api/games/6/still-alive')
        .flush({ error: { code: 'GAME_INVALID_TRANSITION' } }, { status: 409, statusText: 'C' });
      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(el.textContent).toContain('errors.GAME_INVALID_TRANSITION');
      });
      http
        .expectOne('/api/games/mine/overview')
        .flush({ items: [card(6, 'cancelled')], more: {}, totals: {} });
      await settle();
      expect(flags(6)).toEqual([]);
    });
  });

  describe('campaign pause', () => {
    const campaign = (id: number, status: MyGameCardDto['status']): MyGameCardDto => ({
      ...card(id, status),
      kind: 'campaign',
    });
    const show = async (games: MyGameCardDto[]) => {
      fixture.componentInstance['games'].set(games);
      await settle();
    };

    it('a running campaign offers «pause»; the dialog result updates the card', async () => {
      await show([campaign(11, 'started')]);
      expect(actions(11)).toEqual(['edit', 'pause', 'finish', 'cancel']);
      open.mockReturnValueOnce({
        afterClosed: () => of({ ...campaign(11, 'paused'), nextSessionAt: null }),
      });
      article(11).querySelector<HTMLButtonElement>('[data-action="pause"]')!.click();
      await settle();
      await settle();
      expect(open).toHaveBeenCalledWith(
        PauseDialog,
        expect.objectContaining({ data: { gameId: 11, title: 'Гра 11' } }),
      );
      expect(article(11).querySelector('.status')!.textContent).toContain('games.status.paused');
      expect(actions(11)).toEqual(['resume', 'edit', 'recruit', 'finish', 'cancel']);
      expect(el.textContent).toContain('games.pause.done.pause');
      http
        .expectOne('/api/games/mine/overview')
        .flush({ items: [campaign(11, 'paused')], more: {}, totals: {} });
      await settle();
    });

    it('«recruit» on a paused campaign loads the game rule, then opens the date dialog', async () => {
      await show([campaign(12, 'paused')]);
      open.mockReturnValueOnce({
        afterClosed: () => of({ ...campaign(12, 'started'), showWhenFull: true }),
      });
      article(12).querySelector<HTMLButtonElement>('[data-action="recruit"]')!.click();
      await settle();
      const full = { ...campaign(12, 'paused'), weekdays: [1], recurrence: 'weekly' };
      http.expectOne('/api/games/12').flush(full);
      await settle();
      await settle();
      expect(open).toHaveBeenCalledWith(
        ResumeDialog,
        expect.objectContaining({
          data: expect.objectContaining({ recruit: true, viewerTimezone: 'Europe/Kyiv' }),
        }),
      );
      expect(article(12).querySelector('.status')!.textContent).toContain('games.status.started');
      expect(el.textContent).toContain('games.pause.done.recruit');
      http
        .expectOne('/api/games/mine/overview')
        .flush({ items: [campaign(12, 'started')], more: {}, totals: {} });
      await settle();
    });

    it('«finish» from a pause goes through the regular confirmation', async () => {
      await show([campaign(13, 'paused')]);
      open.mockReturnValueOnce({ afterClosed: () => of(true) });
      article(13).querySelector<HTMLButtonElement>('[data-action="finish"]')!.click();
      await settle();
      http.expectOne('/api/games/13/finish').flush(campaign(13, 'finished'));
      await settle();
      http
        .expectOne('/api/games/mine/overview')
        .flush({ items: [campaign(13, 'finished')], more: {}, totals: {} });
      await settle();
      expect(actions(13)).toEqual([]);
    });
  });
});
