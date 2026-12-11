import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter, withComponentInputBinding } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { Meta } from '@angular/platform-browser';
import { MatDialog } from '@angular/material/dialog';
import { LiveAnnouncer } from '@angular/cdk/a11y';
import { TranslateService, provideTranslateService } from '@ngx-translate/core';
import { of, Subject } from 'rxjs';
import type { CatalogDto, GameCardDto, MeDto, PublicProfileDto } from '@nri/shared';
import uk from '../../../../assets/i18n/uk.json';
import { ProfilePage, keepLoadedGames } from './profile-page';
import { AuthStore } from '../../../core/auth/auth.store';
import { SocketService } from '../../../core/realtime/socket.service';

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
    {
      id: 2,
      slug: 'coc',
      name: 'Call of Cthulhu',
      defaultGenreId: 1,
      diceRules: null,
      publisher: null,
      publisherUrl: null,
      isFan: false,
    },
  ],
  genres: [{ id: 1, slug: 'fantasy' }],
  contentWarnings: [],
};

const game: GameCardDto = {
  id: 7,
  title: 'Туман над Дніпром',
  summary: null,
  coverUrl: null,
  system: { id: 1, name: 'D&D 5e' },
  systemOther: null,
  genreId: 1,
  gm: { publicId: 'zzzzzzzzzz', nickname: 'Gandalf', avatarUrl: null },
  format: 'offline',
  city: 'Київ',
  nextSessionAt: null,
  nextSessionWindowMinutes: null,
  timezone: 'Europe/Kyiv',
  freeSlots: 2,
  maxPlayers: 5,
  priceUah: null,
  ageRating: 'none',
  kind: 'campaign',
  language: 'uk',
  sessionsEstimate: null,
  playStyles: [],
  status: 'recruiting',
  gmRating: null,
};

describe('ProfilePage', () => {
  let harness: RouterTestingHarness;
  let http: HttpTestingController;

  const settle = async () => {
    harness.detectChanges();
    await harness.fixture.whenStable();
    harness.detectChanges();
  };
  const el = () => harness.routeNativeElement!;

  async function open(user: MeDto | null, publicId: string, profile: PublicProfileDto | 404) {
    await TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter(
          [
            { path: 'users/:publicId', component: ProfilePage },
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
            on: () => new Subject(),
            sessionLost$: new Subject(),
          },
        },
      ],
    });
    TestBed.inject(AuthStore).setMe(user);
    http = TestBed.inject(HttpTestingController);
    harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(`/users/${publicId}`, ProfilePage);
    await settle();
    http.expectOne('/api/catalog').flush(catalog);
    const req = http.expectOne(`/api/users/${publicId}`);
    if (profile === 404) req.flush({}, { status: 404, statusText: 'Not Found' });
    else req.flush(profile);
    await settle();
  }

  afterEach(() => http.verify());

  it('long game lists: the first page, then more on scroll by offset; nothing repeats', async () => {
    const many = (from: number, n: number) =>
      Array.from({ length: n }, (_, i) => ({ ...game, id: from + i, title: `Гра ${from + i}` }));
    await open(me, 'zzzzzzzzzz', {
      publicId: 'zzzzzzzzzz',
      status: 'active',
      nickname: 'Gandalf',
      avatarUrl: null,
      gamesAsGm: many(1, 12),
      gamesAsGmMore: true,
      gamesAsPlayer: [],
      ratings: { gm: null, playerFromGm: null, playerFromPlayer: null },
    });
    const section = () => el().querySelector<HTMLElement>('section.games')!;
    expect(section().querySelectorAll('nri-game-card')).toHaveLength(12);
    section().querySelector<HTMLButtonElement>('nri-load-more button')!.click();
    http
      .expectOne(
        (r) =>
          r.url === '/api/users/zzzzzzzzzz/games' &&
          r.params.get('role') === 'gm' &&
          r.params.get('offset') === '12',
      )
      .flush({ items: [...many(12, 1), ...many(13, 4)], more: false });
    await settle();
    expect(section().querySelectorAll('nri-game-card')).toHaveLength(16);
    expect(section().querySelector('nri-load-more')).toBeNull();
  });

  it('a quiet re-read keeps the games loaded beyond the first page', () => {
    const list = (ids: number[]) => ids.map((id) => ({ ...game, id }));
    const prev = {
      publicId: 'a',
      status: 'active',
      ratings: { gm: null, playerFromGm: null, playerFromPlayer: null },
      gamesAsGm: list([5, 4, 3, 2, 1]),
    } as PublicProfileDto;
    const fresh = { ...prev, gamesAsGm: list([6, 5, 4]), gamesAsGmMore: true } as PublicProfileDto;
    const merged = keepLoadedGames(prev, fresh);
    expect(merged.gamesAsGm!.map((g) => g.id)).toEqual([6, 5, 4, 2, 1]);
    // У попередньому стані все вже було довантажено — «є ще» знято.
    expect(merged.gamesAsGmMore).toBeUndefined();
    expect(keepLoadedGames({ ...prev, publicId: 'b' }, fresh)).toBe(fresh);
  });

  it('a broken avatar URL falls back to the placeholder', async () => {
    await open(me, 'zzzzzzzzzz', {
      publicId: 'zzzzzzzzzz',
      status: 'active',
      nickname: 'Gandalf',
      avatarUrl: 'https://example.com/broken.png',
      gamesAsGm: [],
      gamesAsPlayer: [],
      ratings: { gm: null, playerFromGm: null, playerFromPlayer: null },
    });
    const img = el().querySelector<HTMLImageElement>('img.avatar')!;
    expect(img.getAttribute('src')).toBe('https://example.com/broken.png');
    expect(el().querySelector('.avatar.placeholder')).toBeNull();
    img.dispatchEvent(new Event('error'));
    await settle();
    expect(el().querySelector('img.avatar')).toBeNull();
    expect(el().querySelector('.avatar.placeholder')).not.toBeNull();
  });

  it("does not render hidden fields on someone else's profile", async () => {
    await open(me, 'zzzzzzzzzz', {
      publicId: 'zzzzzzzzzz',
      status: 'active',
      nickname: 'Gandalf',
      avatarUrl: null,
      // bio, city і favoriteSystemIds приховані — їх немає в JSON.
      preferredFormats: ['online'],
      experience: 'veteran',
      gamesAsGm: [game],
      gamesAsPlayer: [],
      ratings: { gm: null, playerFromGm: null, playerFromPlayer: null },
    });
    const text = el().textContent!;
    expect(el().querySelector('h1')!.textContent).toContain('Gandalf');
    expect(el().querySelector('[data-field="bio"]')).toBeNull();
    expect(el().querySelector('[data-field="city"]')).toBeNull();
    expect(el().querySelector('[data-field="favoriteSystems"]')).toBeNull();
    expect(el().querySelector('[data-field="preferredFormats"]')).not.toBeNull();
    expect(text).toContain('profile.experience.veteran');
    expect(el().querySelectorAll('nri-game-card')).toHaveLength(1);
    // Назва гри — під h2 розділу.
    expect(el().querySelector('nri-game-card h3')).not.toBeNull();
    expect(el().querySelector('nri-game-card h2')).toBeNull();
    // Свій профіль редагують, чужий — ні.
    expect(el().querySelector('a[href="/profile/edit"]')).toBeNull();
  });

  it('renders visible fields, catalog system names and an edit link on my own profile', async () => {
    await open(me, me.publicId, {
      publicId: me.publicId,
      status: 'active',
      nickname: 'Frodo',
      avatarUrl: null,
      bio: 'Люблю хоррор',
      city: 'Львів',
      favoriteSystemIds: [2],
      preferredFormats: [],
      gamesAsGm: [],
      gamesAsPlayer: [],
      ratings: { gm: null, playerFromGm: null, playerFromPlayer: null },
    });
    expect(el().querySelector('[data-field="bio"]')!.textContent).toContain('Люблю хоррор');
    expect(el().querySelector('[data-field="city"]')!.textContent).toContain('Львів');
    expect(el().querySelector('[data-field="favoriteSystems"]')!.textContent).toContain(
      'Call of Cthulhu',
    );
    expect(el().querySelector('a[href="/profile/edit"]')).not.toBeNull();
  });

  it('shows the GM rating and the player rating from GMs and from players', async () => {
    await open(me, 'zzzzzzzzzz', {
      publicId: 'zzzzzzzzzz',
      status: 'active',
      nickname: 'Gandalf',
      avatarUrl: null,
      gamesAsGm: [],
      gamesAsPlayer: [],
      ratings: {
        gm: { overall: 4.6, units: 12, criteria: { preparation: 4.8, safety: 5 } },
        playerFromGm: null,
        playerFromPlayer: { overall: 3.9, units: 5, criteria: {} },
      },
    });
    const block = (k: string) => el().querySelector<HTMLElement>(`[data-rating="${k}"]`)!;
    expect(block('gm').textContent).toContain('4,6');
    expect(block('gm').textContent).toContain('ratings.units.many');
    expect(block('gm').querySelector('[data-criterion="preparation"]')!.textContent).toContain(
      '4,8',
    );
    expect(block('playerFromGm').textContent).toContain('ratings.profile.fromGm');
    expect(block('playerFromGm').textContent).toContain('ratings.summary.none');
    expect(block('playerFromPlayer').textContent).toContain('ratings.profile.fromPlayer');
    expect(block('playerFromPlayer').textContent).toContain('3,9');
  });

  it('a deleted user shows only "deleted user" and is not indexed', async () => {
    await open(null, 'xxxxxxxxxx', {
      publicId: 'xxxxxxxxxx',
      status: 'deleted',
      ratings: { gm: null, playerFromGm: null, playerFromPlayer: null },
    });
    expect(el().querySelector('h1')!.textContent).toContain('user.deleted');
    expect(el().querySelector('[data-field]')).toBeNull();
    expect(TestBed.inject(Meta).getTag("name='robots'")?.content).toBe('noindex');
  });

  const other: PublicProfileDto = {
    publicId: 'zzzzzzzzzz',
    status: 'active',
    nickname: 'Gandalf',
    avatarUrl: null,
    gamesAsGm: [],
    gamesAsPlayer: [],
    ratings: { gm: null, playerFromGm: null, playerFromPlayer: null },
  };

  it("«Complain» is offered on someone else's profile", async () => {
    await open(me, 'zzzzzzzzzz', other);
    expect(el().querySelector('button.complain')!.textContent).toContain(
      'moderation.complain.button',
    );
  });

  it('my own profile: «Copy link» copies the canonical /users address and says so', async () => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    try {
      await open(me, me.publicId, { ...other, publicId: me.publicId, nickname: me.nickname });
      el().querySelector<HTMLButtonElement>('button.copy-link')!.click();
      await harness.fixture.whenStable();
      harness.detectChanges();
      expect(writeText).toHaveBeenCalledWith(`${location.origin}/users/${me.publicId}`);
      expect(el().querySelector('.profile-notice')!.textContent).toContain(
        'profile.page.linkCopied',
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('no «Copy link» on someone else’s profile', async () => {
    await open(me, 'zzzzzzzzzz', other);
    expect(el().querySelector('button.copy-link')).toBeNull();
  });

  it('no «Complain» on my own profile', async () => {
    await open(me, me.publicId, { ...other, publicId: me.publicId, nickname: me.nickname });
    expect(el().querySelector('button.complain')).toBeNull();
  });

  it('no «Complain» for guests', async () => {
    await open(null, 'zzzzzzzzzz', other);
    expect(el().querySelector('button.complain')).toBeNull();
  });

  describe('block', () => {
    const button = () => el().querySelector<HTMLButtonElement>('button.block');
    const answer = (result: boolean) =>
      vi
        .spyOn(TestBed.inject(MatDialog), 'open')
        .mockReturnValue({ afterClosed: () => of(result) } as never);
    const click = async () => {
      button()!.click();
      await settle();
    };

    it('next to «Complain», the same rank; not on my own, for guests or on a deleted one', async () => {
      await open(me, 'zzzzzzzzzz', other);
      const row = [...el().querySelectorAll('.other-actions button')];
      expect(row.map((b) => b.classList.contains('block'))).toEqual([false, true]);
      expect(row[0]!.classList.contains('mat-mdc-button')).toBe(true);
      expect(row[1]!.classList.contains('mat-mdc-button')).toBe(true);
    });

    for (const [who, user, profile] of [
      ['my own profile', me, { ...other, publicId: me.publicId, nickname: me.nickname }],
      ['a guest', null, other],
      ['a deleted account', me, { ...other, status: 'deleted' }],
    ] as const) {
      it(`no button: ${who}`, async () => {
        await open(user, profile.publicId, profile as PublicProfileDto);
        expect(button()).toBeNull();
      });
    }

    it('asks first; blocks and then offers to unblock', async () => {
      await open(me, 'zzzzzzzzzz', other);
      answer(false);
      await click();
      http.expectNone('/api/me/blacklist/zzzzzzzzzz');
      const dialog = answer(true);
      await click();
      expect(dialog).toHaveBeenLastCalledWith(
        expect.anything(),
        expect.objectContaining({
          data: expect.objectContaining({
            text: 'profile.page.block.confirm.block.text',
            danger: true,
          }),
        }),
      );
      const req = http.expectOne('/api/me/blacklist/zzzzzzzzzz');
      expect(req.request.method).toBe('POST');
      req.flush({});
      await settle();
      expect(button()!.textContent).toContain('profile.page.block.unblock');
      expect(el().querySelector('.notice-area')!.textContent).toContain(
        'profile.page.block.done.block',
      );
      await click();
      const del = http.expectOne('/api/me/blacklist/zzzzzzzzzz');
      expect(del.request.method).toBe('DELETE');
      del.flush(null, { status: 204, statusText: 'No Content' });
      await settle();
      expect(button()!.textContent).toContain('profile.page.block.block');
    });

    it('a failed request keeps the state and says why; unblock 404 is a success', async () => {
      await open(me, 'zzzzzzzzzz', { ...other, blockedByMe: true });
      answer(true);
      await click();
      http.expectOne('/api/me/blacklist/zzzzzzzzzz').error(new ProgressEvent('error'));
      await settle();
      expect(el().querySelector('.notice-area [role="alert"]')!.textContent).toContain(
        'shell.connectionError',
      );
      expect(button()!.textContent).toContain('profile.page.block.unblock');
      await click();
      http
        .expectOne('/api/me/blacklist/zzzzzzzzzz')
        .flush({ error: { code: 'NOT_FOUND' } }, { status: 404, statusText: 'x' });
      await settle();
      expect(el().querySelector('.notice-area [role="alert"]')).toBeNull();
      expect(el().querySelector('.notice-area')!.textContent).toContain(
        'profile.page.block.done.unblock',
      );
      expect(button()!.textContent).toContain('profile.page.block.block');
    });

    it('block 404 (deleted meanwhile) says why and re-reads the profile', async () => {
      await open(me, 'zzzzzzzzzz', other);
      answer(true);
      await click();
      http
        .expectOne('/api/me/blacklist/zzzzzzzzzz')
        .flush({ error: { code: 'NOT_FOUND' } }, { status: 404, statusText: 'x' });
      await settle();
      http.expectOne('/api/users/zzzzzzzzzz').flush(other);
      await settle();
      await settle();
      expect(el().querySelector('.notice-area')!.textContent).toContain(
        'members.blocking.notFound',
      );
    });

    it('another profile: the notice is gone, a late answer does not touch it', async () => {
      await open(me, 'zzzzzzzzzz', other);
      answer(true);
      await click();
      http.expectOne('/api/me/blacklist/zzzzzzzzzz').flush({});
      await settle();
      expect(el().querySelector('.profile-notice')).not.toBeNull();
      await click();
      const late = http.expectOne('/api/me/blacklist/zzzzzzzzzz');
      await harness.navigateByUrl('/users/yyyyyyyyyy', ProfilePage);
      await settle();
      http
        .expectOne('/api/users/yyyyyyyyyy')
        .flush({ ...other, publicId: 'yyyyyyyyyy', blockedByMe: true });
      await settle();
      expect(el().querySelector('.profile-notice')).toBeNull();
      late.flush(null, { status: 204, statusText: 'No Content' });
      await settle();
      expect(el().querySelector('.profile-notice')).toBeNull();
      expect(button()!.textContent).toContain('profile.page.block.unblock');
    });
  });

  it('a globally blocked account is labelled «Account blocked»', async () => {
    await open(null, 'zzzzzzzzzz', { ...other, blocked: true });
    expect(el().querySelector('h1 nri-blocked-badge')!.textContent).toContain('moderation.blocked');
  });

  it('shows "not found" for an unknown user', async () => {
    await open(null, 'nnnnnnnnnn', 404);
    expect(el().textContent).toContain('profile.page.notFound');
  });

  describe('hidden games', () => {
    const own = (hiddenGameIds?: number[]): PublicProfileDto => ({
      publicId: me.publicId,
      status: 'active',
      nickname: 'Frodo',
      avatarUrl: null,
      gamesAsGm: [],
      gamesAsPlayer: [game],
      ...(hiddenGameIds ? { hiddenGameIds } : {}),
      ratings: { gm: null, playerFromGm: null, playerFromPlayer: null },
    });

    it('owner sees «hide» button and the explanation; clicking hides via PUT and flips the button', async () => {
      await open(me, me.publicId, own([]));
      expect(el().querySelector('[data-hide-hint]')).not.toBeNull();
      expect(el().querySelector('[data-hidden-badge]')).toBeNull();
      const btn = el().querySelector<HTMLButtonElement>('button.hide-toggle')!;
      expect(btn.textContent).toContain('profile.page.hidden.hide');
      btn.click();
      http.expectOne({ method: 'PUT', url: '/api/me/history/7/hidden' }).flush(null);
      await settle();
      expect(el().querySelector('[data-hidden-badge]')).not.toBeNull();
      expect(el().querySelector('button.hide-toggle')!.textContent).toContain(
        'profile.page.hidden.show',
      );
      el().querySelector<HTMLButtonElement>('button.hide-toggle')!.click();
      http.expectOne({ method: 'DELETE', url: '/api/me/history/7/hidden' }).flush(null);
      await settle();
      expect(el().querySelector('[data-hidden-badge]')).toBeNull();
    });

    it('the toggle names the game and the change is announced', async () => {
      await open(me, me.publicId, own([]));
      const translate = TestBed.inject(TranslateService);
      translate.setTranslation('uk', uk);
      translate.use('uk');
      await settle();
      const announce = vi.spyOn(TestBed.inject(LiveAnnouncer), 'announce').mockResolvedValue();
      const btn = () => el().querySelector<HTMLButtonElement>('button.hide-toggle')!;
      expect(btn().getAttribute('aria-label')).toBe('Приховати з профілю гру «Туман над Дніпром»');
      btn().click();
      http.expectOne('/api/me/history/7/hidden').flush(null);
      await settle();
      expect(btn().getAttribute('aria-label')).toBe('Показати в профілі гру «Туман над Дніпром»');
      expect(announce).toHaveBeenLastCalledWith(
        'Гру «Туман над Дніпром» приховано з профілю.',
        'polite',
      );
      btn().click();
      http.expectOne('/api/me/history/7/hidden').flush(null);
      await settle();
      expect(announce).toHaveBeenLastCalledWith(
        'Гру «Туман над Дніпром» знову видно в профілі.',
        'polite',
      );
    });

    it('a failed request leaves the state and shows an error', async () => {
      await open(me, me.publicId, own([]));
      el().querySelector<HTMLButtonElement>('button.hide-toggle')!.click();
      http
        .expectOne('/api/me/history/7/hidden')
        .flush({}, { status: 500, statusText: 'Server Error' });
      await settle();
      expect(el().querySelector('[data-hidden-badge]')).toBeNull();
      expect(el().textContent).toContain('profile.page.hidden.error');
    });

    it('staff see the «Hidden» badge on another user’s profile but no toggle', async () => {
      await open({ ...me, role: 'moderator' }, 'zzzzzzzzzz', {
        ...other,
        gamesAsPlayer: [game],
        hiddenGameIds: [7],
      });
      expect(el().querySelector('[data-hidden-badge]')).not.toBeNull();
      expect(el().querySelector('button.hide-toggle')).toBeNull();
      expect(el().querySelector('[data-hide-hint]')).toBeNull();
    });

    it('other viewers get no badge and no toggle', async () => {
      await open(me, 'zzzzzzzzzz', { ...other, gamesAsPlayer: [game] });
      expect(el().querySelector('[data-hidden-badge]')).toBeNull();
      expect(el().querySelector('button.hide-toggle')).toBeNull();
    });
  });
});
