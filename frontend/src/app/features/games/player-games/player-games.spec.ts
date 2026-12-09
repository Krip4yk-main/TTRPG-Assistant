import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { provideTranslateService } from '@ngx-translate/core';
import { Subject } from 'rxjs';
import type {
  GameCardDto,
  PlayerArchiveGameDto,
  PlayerGamesDto,
  PlayerSessionDto,
  RestrictedGameDto,
} from '@nri/shared';
import { SocketService } from '../../../core/realtime/socket.service';
import { VIEWS_DEBOUNCE_MS } from '../../../core/views/views.service';
import { TEST_NOW } from '../../../../testing/test-now';
import { PlayerGames } from './player-games';

const HOUR = 3_600_000;
const at = (hours: number) => new Date(TEST_NOW + hours * HOUR).toISOString();

function card(id: number, over: Partial<GameCardDto> = {}): GameCardDto {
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
    nextSessionAt: null,
    nextSessionWindowMinutes: null,
    timezone: 'Europe/Kyiv',
    freeSlots: 3,
    maxPlayers: 5,
    priceUah: null,
    ageRating: 'none',
    kind: 'campaign',
    language: 'uk',
    sessionsEstimate: null,
    playStyles: [],
    status: 'started',
    gmRating: null,
    ...over,
  };
}

const restricted: RestrictedGameDto = {
  restricted: true,
  id: 30,
  title: 'Темна гра',
  ageRating: '18+',
  gm: { publicId: 'zzzzzzzzzz', nickname: 'Gandalf', avatarUrl: null },
} as RestrictedGameDto;

function session(id: number, over: Partial<PlayerSessionDto['session']> = {}): PlayerSessionDto {
  const game = card(id * 10);
  return {
    session: {
      id,
      gameId: game.id,
      startsAt: at(24),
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
      ...over,
    } as PlayerSessionDto['session'],
    game: { ...game, gm: { ...game.gm } },
  };
}

const archived = (id: number, former = false): PlayerArchiveGameDto => ({
  game: card(id, { status: former ? 'started' : 'finished' }),
  former,
  endedAt: at(-24),
});

const dto = (over: Partial<PlayerGamesDto> = {}): PlayerGamesDto => ({
  upcoming: [],
  current: [],
  archive: { items: [], nextCursor: null },
  ...over,
});

describe('PlayerGames', () => {
  let fixture: ComponentFixture<PlayerGames>;
  let http: HttpTestingController;
  let el: HTMLElement;
  let pings: Subject<unknown>;
  const request = vi.fn(() => Promise.resolve({ ok: true, members: true }));
  const send = vi.fn();

  const settle = async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };
  const tick = async () => {
    await new Promise((r) => setTimeout(r));
    await settle();
  };

  async function create() {
    request.mockClear();
    send.mockClear();
    pings = new Subject();
    await TestBed.configureTestingModule({
      imports: [PlayerGames],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        provideTranslateService(),
        {
          provide: SocketService,
          useValue: {
            on: () => pings,
            request,
            send,
            isConnected: () => true,
            connected$: new Subject(),
            sessionLost$: new Subject(),
            connect: vi.fn(),
            disconnect: vi.fn(),
          },
        },
      ],
    }).compileComponents();
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(PlayerGames);
    el = fixture.nativeElement as HTMLElement;
    document.body.append(el);
    await settle();
    http.expectOne('/api/catalog').flush({ systems: [], genres: [], contentWarnings: [] });
  }

  async function show(d: PlayerGamesDto) {
    await create();
    http.expectOne('/api/me/player-games').flush(d);
    await settle();
  }

  afterEach(() => {
    http.verify();
    el.remove();
  });

  const row = (id: number) => el.querySelector<HTMLElement>(`[data-session-id="${id}"]`)!;
  const rsvp = (id: number, st: string) =>
    row(id).querySelector<HTMLButtonElement>(`[data-rsvp="${st}"]`)!;

  it('sessions, current games (restricted too) and the archive', async () => {
    await show(
      dto({
        upcoming: [session(1, { startWindowMinutes: 120, rescheduled: true })],
        current: [card(10), restricted],
        archive: { items: [archived(40), archived(41, true)], nextCursor: null },
      }),
    );
    expect(row(1).querySelector('a.game-link')!.getAttribute('href')).toBe('/games/10');
    expect(row(1).querySelector('.approx')).not.toBeNull();
    expect(row(1).querySelector('.rescheduled')).not.toBeNull();
    expect(el.querySelectorAll('.current li')).toHaveLength(2);
    const ended = [...el.querySelectorAll('.archived .ended')].map((e) => e.textContent!.trim());
    expect(ended).toEqual(['games.player.ended', 'games.player.former']);
    expect(el.querySelector('.more-archive')).toBeNull();
  });

  it('a quick-jump bar to the sections, like «Мої заявки» (archive — only when there is one)', async () => {
    await show(dto({ upcoming: [session(1)], current: [card(10)] }));
    const jumps = () =>
      [...el.querySelectorAll<HTMLButtonElement>('nav.group-nav button.group-jump')].map((b) => [
        b.dataset['jump'],
        b.querySelector('.count')!.textContent,
      ]);
    expect(jumps()).toEqual([
      ['upcoming-title', '1'],
      ['current-title', '1'],
    ]);
    TestBed.resetTestingModule();
    el.remove();
    await show(dto({ current: [card(10)], archive: { items: [archived(40)], nextCursor: null } }));
    expect(jumps().map(([id]) => id)).toEqual(['upcoming-title', 'current-title', 'archive-title']);
  });

  it('a deleted GM has no link; a started session has no RSVP', async () => {
    const started = session(1, { startsAt: at(-1) });
    started.game.gm.nickname = null;
    await show(dto({ upcoming: [started] }));
    expect(row(1).querySelector('.gm-link')).toBeNull();
    expect(row(1).textContent).toContain('user.deleted');
    expect(row(1).querySelector('.rsvp')).toBeNull();
    expect(row(1).textContent).toContain('games.player.started');
  });

  it('nothing at all — the empty state; partly empty — a line per section', async () => {
    await show(dto());
    expect(el.textContent).toContain('games.player.empty');
    expect(el.querySelector('.upcoming')).toBeNull();
    TestBed.resetTestingModule();
    el.remove();
    await show(dto({ archive: { items: [archived(40)], nextCursor: null } }));
    expect(el.textContent).toContain('games.player.noUpcoming');
    expect(el.textContent).toContain('games.player.noCurrent');
  });

  it('only the nearest six sessions at first; the rest on demand, focus on the first added', async () => {
    await show(dto({ upcoming: [1, 2, 3, 4, 5, 6, 7, 8].map((id) => session(id)) }));
    expect(el.querySelectorAll('.session')).toHaveLength(6);
    el.querySelector<HTMLButtonElement>('.all-upcoming')!.click();
    await tick();
    expect(el.querySelectorAll('.session')).toHaveLength(8);
    expect(document.activeElement).toBe(row(7).querySelector('a'));
    expect(el.querySelector('.all-upcoming')).toBeNull();
  });

  it('RSVP right in the list: optimistic, saved', async () => {
    await show(dto({ upcoming: [session(1)] }));
    rsvp(1, 'going').click();
    await settle();
    expect(rsvp(1, 'going').getAttribute('aria-pressed')).toBe('true');
    const req = http.expectOne({ method: 'PUT', url: '/api/sessions/1/rsvp' });
    expect(req.request.body).toEqual({ status: 'going' });
    req.flush(session(1, { myRsvp: 'going' }).session);
    await tick();
    expect(el.textContent).toContain('sessions.rsvp.saved.going');
    rsvp(1, 'going').click();
    await settle();
  });

  it('RSVP refused: the answer goes back and the list is reread', async () => {
    await show(dto({ upcoming: [session(1, { myRsvp: 'going' })] }));
    rsvp(1, 'not_going').click();
    http
      .expectOne({ method: 'PUT', url: '/api/sessions/1/rsvp' })
      .flush({ error: { code: 'SESSION_STATE' } }, { status: 409, statusText: 'x' });
    await tick();
    expect(rsvp(1, 'going').getAttribute('aria-pressed')).toBe('true');
    expect(el.querySelector('[role="alert"]')).not.toBeNull();
    http.expectOne('/api/me/player-games').flush(dto({ current: [card(10)] }));
    await tick();
    expect(row(1)).toBeNull();
  });

  it('the archive loads page by page without repeats; focus — on the first added', async () => {
    await show(dto({ archive: { items: [archived(40)], nextCursor: 'c1' } }));
    const more = () => el.querySelector<HTMLButtonElement>('.more-archive button');
    more()!.click();
    http
      .expectOne('/api/me/player-games/archive?cursor=c1')
      .flush({}, { status: 500, statusText: 'x' });
    await tick();
    expect(el.textContent).toContain('games.player.archiveError');
    more()!.click();
    http
      .expectOne('/api/me/player-games/archive?cursor=c1')
      .flush({ items: [archived(40), archived(41)], nextCursor: null });
    await tick();
    const ids = [...el.querySelectorAll<HTMLElement>('[data-archived]')].map(
      (e) => e.dataset['archived'],
    );
    expect(ids).toEqual(['40', '41']);
    expect(more()).toBeNull();
    expect(document.activeElement?.closest('[data-archived]')?.getAttribute('data-archived')).toBe(
      '41',
    );
  });

  it('pings raise the banner; refresh keeps the loaded archive and drops a returned game', async () => {
    await show(
      dto({
        upcoming: [session(1)],
        current: [card(10)],
        archive: { items: [archived(40)], nextCursor: 'c1' },
      }),
    );
    expect(request).toHaveBeenCalledWith('game.watch', { gameId: 10 });
    el.querySelector<HTMLButtonElement>('.more-archive button')!.click();
    http
      .expectOne('/api/me/player-games/archive?cursor=c1')
      .flush({ items: [archived(41), archived(42)], nextCursor: 'c3' });
    await tick();

    pings.next({ gameId: 10, scope: 'sessions' });
    await settle();
    const button = [...el.querySelectorAll('nri-update-banner button')].at(-1) as HTMLElement;
    button.click();
    http.expectOne('/api/me/player-games').flush(
      dto({
        upcoming: [session(1, { startsAt: at(48) })],
        current: [card(42)],
        archive: { items: [archived(40)], nextCursor: 'c1' },
      }),
    );
    await tick();
    const ids = [...el.querySelectorAll<HTMLElement>('[data-archived]')].map(
      (e) => e.dataset['archived'],
    );
    expect(ids).toEqual(['40', '41']);
    expect(row(1).classList).toContain('nri-flash');
    expect(send).toHaveBeenCalledTimes(0);
    el.querySelector<HTMLButtonElement>('.more-archive button')!.click();
    http.expectOne('/api/me/player-games/archive?cursor=c3').flush({ items: [], nextCursor: null });
    await tick();
    fixture.destroy();
    expect(send).toHaveBeenCalledWith('game.unwatch', { gameId: 10 });
  });

  it('a failed load offers a retry', async () => {
    await create();
    http.expectOne('/api/me/player-games').flush({}, { status: 404, statusText: 'x' });
    await settle();
    el.querySelector<HTMLButtonElement>('.load-error button')!.click();
    http.expectOne('/api/me/player-games').flush(dto({ current: [card(10)] }));
    await tick();
    expect(el.querySelectorAll('.current li')).toHaveLength(1);
  });

  it('new sessions are marked seen', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      await show(dto({ upcoming: [session(1, { seen: 'new' })] }));
      expect(row(1).querySelector('[data-seen="new"]')).not.toBeNull();
      vi.advanceTimersByTime(VIEWS_DEBOUNCE_MS);
      const req = http.expectOne('/api/me/views');
      expect(req.request.body).toEqual({ entityType: 'session', ids: [1] });
      req.flush(null);
    } finally {
      vi.useRealTimers();
    }
  });
});
