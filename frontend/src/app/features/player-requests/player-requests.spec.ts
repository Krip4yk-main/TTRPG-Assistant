import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { type Type } from '@angular/core';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter, Router } from '@angular/router';
import { provideTranslateService } from '@ngx-translate/core';
import { Subject } from 'rxjs';
import type {
  MeDto,
  MyPlayerRequestDto,
  PlayerCandidateDto,
  PlayerRequestInput,
  PlayersDto,
} from '@nri/shared';
import { AuthStore } from '../../core/auth/auth.store';
import { SocketService } from '../../core/realtime/socket.service';
import { InviteBanner } from './invite-banner/invite-banner';
import { LookingPage } from './looking-page/looking-page';
import { PlayersPage } from './players-page/players-page';

const CATALOG = {
  systems: [{ id: 1, name: 'D&D 5e' }],
  genres: [{ id: 2, slug: 'fantasy' }],
  contentWarnings: [],
};
const WISH: PlayerRequestInput = {
  systemIds: [1],
  genreIds: [2],
  excludeSystemIds: [],
  excludeGenreIds: [],
  format: 'offline',
  city: 'Київ',
  kind: 'campaign',
  language: 'uk',
  freeOnly: true,
  about: 'Хочу пригод',
};

let http: HttpTestingController;
let el: HTMLElement;

function create<T>(type: Type<T>, inputs: Record<string, unknown> = {}): ComponentFixture<T> {
  TestBed.configureTestingModule({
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
          sessionLost$: new Subject(),
          on: () => new Subject(),
        },
      },
    ],
  });
  TestBed.inject(AuthStore).setMe({
    id: 1,
    nickname: 'Ада',
    status: 'active',
    timezone: 'Europe/Kyiv',
  } as unknown as MeDto);
  http = TestBed.inject(HttpTestingController);
  const fixture = TestBed.createComponent(type);
  for (const [k, v] of Object.entries(inputs)) fixture.componentRef.setInput(k, v);
  el = fixture.nativeElement as HTMLElement;
  return fixture;
}

const settle = async (f: ComponentFixture<unknown>) => {
  await f.whenStable();
  await new Promise((r) => setTimeout(r));
  await f.whenStable();
};
const click = (selector: string) => el.querySelector<HTMLElement>(selector)!.click();
const failure = (code: string, status = 409) =>
  [{ error: { code } }, { status, statusText: 'x' }] as const;

describe('LookingPage', () => {
  const mine = (p: Partial<MyPlayerRequestDto> = {}): MyPlayerRequestDto => ({
    request: WISH,
    status: 'active',
    expiresAt: '2026-12-31T10:00:00.000Z',
    invites: [],
    ...p,
  });
  const open = async (dto: MyPlayerRequestDto) => {
    const f = create(LookingPage);
    await f.whenStable();
    http.expectOne('/api/catalog').flush(CATALOG);
    http.expectOne('/api/me/looking').flush(dto);
    await settle(f);
    return f;
  };

  it('nothing yet: publish; then pause keeps the form and remove clears it', async () => {
    const f = await open(mine({ request: null, status: 'none', expiresAt: null }));
    expect(el.querySelector('.status')).toBeNull();
    expect(el.querySelector('.remove')).toBeNull();
    expect(el.querySelector('.save')!.textContent).toContain('looking.actions.publish');
    const about = el.querySelector<HTMLTextAreaElement>('textarea')!;
    about.value = 'Привіт';
    about.dispatchEvent(new Event('input'));
    click('.save');
    await settle(f);
    const put = http.expectOne({ method: 'PUT', url: '/api/me/looking' });
    expect(put.request.body).toMatchObject({ about: 'Привіт', systemIds: [], format: null });
    put.flush(mine());
    await settle(f);
    expect(el.querySelector('.status')!.getAttribute('data-status')).toBe('active');
    expect(el.textContent).toContain('looking.saved');
    click('.pause');
    await settle(f);
    http.expectOne('/api/me/looking/pause').flush(mine({ status: 'paused' }));
    await settle(f);
    expect(el.querySelector('.pause')).toBeNull();
    expect(el.querySelector('.save')!.textContent).toContain('looking.actions.renew');
    click('.remove');
    await settle(f);
    http
      .expectOne({ method: 'DELETE', url: '/api/me/looking' })
      .flush(mine({ request: null, status: 'none', expiresAt: null }));
    await settle(f);
    expect(el.querySelector<HTMLTextAreaElement>('textarea')!.value).toBe('');
  });

  it('the city only when it may matter; a failed save says why and keeps the text', async () => {
    const f = await open(mine());
    expect(el.querySelector<HTMLInputElement>('[name="city"]')!.value).toBe('Київ');
    click('.save');
    await settle(f);
    http
      .expectOne({ method: 'PUT', url: '/api/me/looking' })
      .flush(...failure('RATE_LIMITED', 429));
    await settle(f);
    expect(el.textContent).toContain('errors.RATE_LIMITED');
    expect(el.querySelector<HTMLTextAreaElement>('textarea')!.value).toBe('Хочу пригод');
  });

  it('online: no city field', async () => {
    await open(mine({ request: { ...WISH, format: 'online', city: null } }));
    expect(el.querySelector('[name="city"]')).toBeNull();
  });

  it('invites: an open one can be declined, the rest only show their state', async () => {
    const invite = {
      gameId: 5,
      title: 'Тіні',
      gm: { publicId: 'gm1', nickname: 'Майстер', avatarUrl: null },
      status: 'pending' as const,
      createdAt: '2026-12-01T10:00:00.000Z',
      open: true,
      gameStatus: 'recruiting' as const,
    };
    const f = await open(
      mine({
        invites: [
          invite,
          { ...invite, gameId: 6, open: false },
          { ...invite, gameId: 7, status: 'accepted' },
        ],
      } as Partial<MyPlayerRequestDto>),
    );
    expect(el.querySelectorAll('.invite')).toHaveLength(3);
    expect(el.querySelectorAll('.invite .decline')).toHaveLength(1);
    expect(el.textContent).toContain('looking.invites.status.closed');
    expect(el.textContent).toContain('looking.invites.status.accepted');
    click('.decline');
    await settle(f);
    http.expectOne({ method: 'DELETE', url: '/api/games/5/invite' }).flush({ invite: 'declined' });
    await settle(f);
    expect(el.querySelector('.decline')).toBeNull();
    expect(el.textContent).toContain('looking.invites.declined');
  });

  it('a load error can be retried', async () => {
    const f = create(LookingPage);
    await f.whenStable();
    http.expectOne('/api/catalog').flush(CATALOG);
    http.expectOne('/api/me/looking').flush(...failure('INTERNAL', 500));
    await settle(f);
    click('[role="alert"] button');
    await settle(f);
    http.expectOne('/api/me/looking').flush(mine());
    await settle(f);
    expect(el.querySelector('.wish')).not.toBeNull();
  });
});

describe('PlayersPage', () => {
  const player = (p: Partial<PlayerCandidateDto> = {}): PlayerCandidateDto => ({
    player: { publicId: 'p1', nickname: 'Фродо', avatarUrl: null },
    ...WISH,
    match: {
      system: true,
      genre: false,
      format: null,
      kind: null,
      language: true,
      price: null,
      time: 'part',
    },
    invite: null,
    ...p,
  });
  const list = (p: Partial<PlayersDto> = {}): PlayersDto => ({
    games: [
      { id: 5, title: 'Тіні' },
      { id: 6, title: 'Вежа' },
    ],
    gameId: 5,
    players: [player()],
    invitesLeft: 2,
    ...p,
  });
  const open = async (gameId: string | undefined, url: string, dto: PlayersDto) => {
    const f = create(PlayersPage, { gameId });
    await f.whenStable();
    http.expectOne('/api/catalog').flush(CATALOG);
    http.expectOne(url).flush(dto);
    await settle(f);
    return f;
  };

  it('marks without «any» and «unknown», wishes by name', async () => {
    await open('5', '/api/players?gameId=5', list());
    const marks = [...el.querySelectorAll('.mark')].map((m) => m.getAttribute('data-mark'));
    expect(marks).toEqual(['yes', 'no', 'yes', 'part']);
    expect([...el.querySelectorAll('.want')].map((w) => w.textContent.trim())).toEqual([
      'D&D 5e',
      'Київ',
      'genres.fantasy',
      'games.format.offline',
      'games.kind.campaign',
      'games.language.uk',
      'players.freeOnly',
    ]);
    expect(el.querySelector('.about')!.textContent).toContain('Хочу пригод');
  });

  it('an invite: the state and the rest for today; the limit turns buttons off', async () => {
    const two = [
      player(),
      player({ player: { publicId: 'p2', nickname: 'Сем', avatarUrl: null } }),
    ];
    const f = await open('x', '/api/players', list({ players: two, invitesLeft: 1 }));
    click('.invite');
    await settle(f);
    const req = http.expectOne('/api/players/p1/invite');
    expect(req.request.body).toEqual({ gameId: 5 });
    req.flush(null, { status: 204, statusText: 'x' });
    await settle(f);
    expect(el.querySelector('.invite-state')!.getAttribute('data-status')).toBe('pending');
    const other = el.querySelector<HTMLButtonElement>('.invite')!;
    expect(other.getAttribute('aria-disabled')).toBe('true');
  });

  it('already invited from another tab — the state without spending; another error — said', async () => {
    const f = await open('5', '/api/players?gameId=5', list());
    click('.invite');
    await settle(f);
    http.expectOne('/api/players/p1/invite').flush(...failure('INVITE_NOT_ALLOWED', 403));
    await settle(f);
    expect(el.textContent).toContain('errors.INVITE_NOT_ALLOWED');
    click('.invite');
    await settle(f);
    http.expectOne('/api/players/p1/invite').flush(...failure('INVITE_EXISTS'));
    await settle(f);
    expect(el.querySelector('.invite-state')).not.toBeNull();
  });

  it('another game — in the address', async () => {
    const f = await open('5', '/api/players?gameId=5', list());
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    (f.componentInstance as unknown as { pick(id: number): void }).pick(6);
    expect(navigate).toHaveBeenCalledWith([], { queryParams: { gameId: 6 }, replaceUrl: true });
    f.componentRef.setInput('gameId', '6');
    await f.whenStable();
    http.expectOne('/api/players?gameId=6').flush(list({ gameId: 6, players: [] }));
    await settle(f);
    expect(el.textContent).toContain('players.empty');
  });

  it('an old bookmark of a closed game — the first of the others', async () => {
    const f = create(PlayersPage, { gameId: '9' });
    await f.whenStable();
    http.expectOne('/api/catalog').flush(CATALOG);
    http.expectOne('/api/players?gameId=9').flush(...failure('NOT_FOUND', 404));
    await settle(f);
    http.expectOne('/api/players').flush(list());
    await settle(f);
    expect(el.querySelectorAll('.player')).toHaveLength(1);
  });

  it('no open game: the server answers 200 without games — the page explains, no error', async () => {
    const f = create(PlayersPage);
    await f.whenStable();
    http.expectOne('/api/catalog').flush(CATALOG);
    http.expectOne('/api/players').flush({ games: [], gameId: null, players: [], invitesLeft: 0 });
    await settle(f);
    expect(el.textContent).toContain('players.noGame');
    expect(el.querySelectorAll('.player')).toHaveLength(0);
  });

  it.each([
    ['PLAYERS_NO_OPEN_GAME', 'players.noGame'],
    ['INTERNAL', 'players.loadError'],
  ])('%s', async (code, text) => {
    const f = create(PlayersPage);
    await f.whenStable();
    http.expectOne('/api/catalog').flush(CATALOG);
    http.expectOne('/api/players').flush(...failure(code, code === 'INTERNAL' ? 500 : 403));
    await settle(f);
    expect(el.textContent).toContain(text);
  });
});

describe('InviteBanner', () => {
  const open = async (invite: unknown) => {
    const f = create(InviteBanner, { gameId: 7 });
    await f.whenStable();
    const req = http.expectOne('/api/games/7/invite');
    if (invite === undefined) req.flush(null, { status: 404, statusText: 'x' });
    else req.flush({ invite });
    await settle(f);
    return f;
  };

  it.each([[null], ['declined'], ['accepted'], [undefined]])('no banner: %s', async (invite) => {
    await open(invite);
    expect(el.textContent.trim()).toBe('');
  });

  it('decline; a failure leaves the banner', async () => {
    const f = await open('pending');
    click('.decline');
    await settle(f);
    http
      .expectOne({ method: 'DELETE', url: '/api/games/7/invite' })
      .flush(...failure('INTERNAL', 500));
    await settle(f);
    expect(el.textContent).toContain('looking.banner.error');
    click('.decline');
    await settle(f);
    http.expectOne({ method: 'DELETE', url: '/api/games/7/invite' }).flush({ invite: 'declined' });
    await settle(f);
    expect(el.querySelector('.banner')).toBeNull();
    expect(el.textContent).toContain('looking.invites.declined');
  });
});
