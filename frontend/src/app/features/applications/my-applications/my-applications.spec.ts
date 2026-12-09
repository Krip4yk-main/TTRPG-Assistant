import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { MatDialog } from '@angular/material/dialog';
import { provideTranslateService } from '@ngx-translate/core';
import { of, Subject } from 'rxjs';
import type { GameCardDto, MyApplicationDto, MyApplicationsOverviewDto } from '@nri/shared';
import { MyApplications, decidedLater, groupOf } from './my-applications';
import { ConfirmDialog } from '../../../shared/confirm-dialog/confirm-dialog';
import { SocketService } from '../../../core/realtime/socket.service';

const card: GameCardDto = {
  id: 7,
  title: 'Туман над Дніпром',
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

const base: MyApplicationDto = {
  id: 1,
  gameId: 7,
  status: 'pending',
  message: 'Привіт, майстре',
  answers: [],
  questions: null,
  constraints: [
    { id: 'aaaaaaaa', text: 'Без павуків', response: 'partial', comment: 'Лише згадки' },
    { id: 'bbbbbbbb', text: 'До 22:00', response: null, comment: null },
  ],
  cancelReason: null,
  createdAt: '2026-11-20T10:00:00.000Z',
  decidedAt: null,
  membership: null,
  game: card,
  seen: 'seen',
};

const list: MyApplicationDto[] = [
  base,
  {
    ...base,
    id: 2,
    gameId: 8,
    status: 'cancelled',
    cancelReason: 'age_rating',
    constraints: [],
    message: null,
    decidedAt: '2026-11-21T10:00:00.000Z',
    game: {
      id: 8,
      title: 'Темна вежа',
      gm: card.gm,
      ageRating: '18+',
      restricted: true,
    },
  },
  {
    ...base,
    id: 3,
    gameId: 9,
    status: 'approved',
    constraints: [],
    game: { ...card, id: 9, title: 'Затверджена' },
  },
];

describe('MyApplications', () => {
  let fixture: ComponentFixture<MyApplications>;
  let http: HttpTestingController;
  let el: HTMLElement;
  let dialogOpen: ReturnType<typeof vi.fn>;
  let pings: Subject<unknown>;

  const settle = async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };

  async function create(
    items: MyApplicationDto[] = list,
    more: MyApplicationsOverviewDto['more'] = {},
    totals: MyApplicationsOverviewDto['totals'] = {},
  ) {
    dialogOpen = vi.fn();
    pings = new Subject();
    await TestBed.configureTestingModule({
      imports: [MyApplications],
      providers: [
        {
          provide: SocketService,
          useValue: {
            on: (ev: string) => (ev === 'game.changed' ? pings : new Subject()),
            connected$: new Subject(),
            isConnected: () => false,
            sessionLost$: new Subject(),
            connect: vi.fn(),
            disconnect: vi.fn(),
            request: vi.fn(),
            send: vi.fn(),
          },
        },
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        provideTranslateService(),
        { provide: MatDialog, useValue: { open: dialogOpen } },
      ],
    }).compileComponents();
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(MyApplications);
    el = fixture.nativeElement as HTMLElement;
    await settle();
    http.expectOne('/api/me/applications/overview').flush({ items, more, totals });
    await settle();
  }

  afterEach(() => http.verify());

  const group = (status: string) => el.querySelector(`section[data-status="${status}"]`);
  const card$ = (id: number) => el.querySelector<HTMLElement>(`[data-application-id="${id}"]`)!;

  it('groups applications by status, pending first', async () => {
    await create();
    const groups = [...el.querySelectorAll('section[data-status]')].map((s) =>
      s.getAttribute('data-status'),
    );
    expect(groups).toEqual(['pending', 'approved', 'cancelled']);
    expect(group('pending')!.textContent).toContain('Туман над Дніпром');
    expect(group('approved')!.textContent).toContain('Затверджена');
    expect(card$(1).querySelector('nri-game-card a[href="/games/7"]')).not.toBeNull();
  });

  it('shows an expired application in its own group, without the withdraw action', async () => {
    await create([
      ...list,
      { ...base, id: 4, gameId: 10, status: 'expired', game: { ...card, id: 10, title: 'Забута' } },
    ]);
    const groups = [...el.querySelectorAll('section[data-status]')].map((s) =>
      s.getAttribute('data-status'),
    );
    expect(groups).toEqual(['pending', 'approved', 'cancelled', 'expired']);
    expect(group('expired')!.textContent).toContain('games.applications.statusGroup.expired');
    const c = card$(4);
    expect(c.textContent).toContain('Забута');
    expect(c.querySelector('.status')!.textContent).toContain('games.applications.status.expired');
    expect(c.querySelector('button')?.textContent ?? '').not.toContain(
      'games.applications.my.withdraw',
    );
  });

  it('shows the cancel reason and a restricted game without details', async () => {
    await create();
    const c = card$(2);
    expect(c.textContent).toContain('games.applications.cancelReason.age_rating');
    expect(c.textContent).toContain('Темна вежа');
    expect(c.textContent).toContain('games.ageRating.18+');
  });

  it('показує питання зі знімка й відповіді; без знімка — лише відповіді з приміткою', async () => {
    await create([
      { ...base, answers: ['Ельф'], questions: ['Хто ваш персонаж?'] },
      { ...base, id: 3, answers: ['Багато'], questions: null },
    ]);
    const snap = card$(1);
    expect(snap.querySelector('dt')!.textContent).toContain('Хто ваш персонаж?');
    expect(snap.querySelector('dd')!.textContent).toContain('Ельф');
    expect(snap.querySelector('.questions-note')).toBeNull();
    const old = card$(3);
    expect(old.querySelector('dt')).toBeNull();
    expect(old.querySelector('dd')!.textContent).toContain('Багато');
    expect(old.querySelector('.questions-note')!.textContent).toContain(
      'games.applications.my.questionsMayHaveChanged',
    );
  });

  it('shows the GM responses to my constraints', async () => {
    await create();
    const items = card$(1).querySelectorAll('.constraints li');
    expect(items).toHaveLength(2);
    expect(items[0]!.textContent).toContain('Без павуків');
    expect(items[0]!.textContent).toContain('games.applications.constraintResponse.partial');
    expect(items[0]!.textContent).toContain('Лише згадки');
    expect(items[1]!.textContent).toContain('games.applications.constraintResponse.none');
  });

  it('withdraw: no request without confirmation; DELETE after it, card moves to withdrawn', async () => {
    await create();
    const button = () => card$(1).querySelector<HTMLButtonElement>('button.withdraw')!;
    expect(card$(3).querySelector('button.withdraw')).toBeNull();

    dialogOpen.mockReturnValueOnce({ afterClosed: () => of(false) });
    button().click();
    await settle();
    expect(dialogOpen).toHaveBeenCalledWith(ConfirmDialog, expect.anything());
    http.expectNone('/api/applications/1');

    dialogOpen.mockReturnValueOnce({ afterClosed: () => of(true) });
    button().click();
    await settle();
    const req = http.expectOne('/api/applications/1');
    expect(req.request.method).toBe('DELETE');
    const dto: Partial<MyApplicationDto> = { ...base, status: 'withdrawn' };
    delete dto.game;
    req.flush({ ...dto, decidedAt: '2026-11-25T10:00:00.000Z' });
    await settle();
    expect(group('pending')).toBeNull();
    expect(group('withdrawn')!.textContent).toContain('Туман над Дніпром');
    expect(el.textContent).toContain('games.applications.my.withdrawn');
  });

  it('withdraw conflict: shows the error and silently reloads the list', async () => {
    await create();
    dialogOpen.mockReturnValueOnce({ afterClosed: () => of(true) });
    card$(1).querySelector<HTMLButtonElement>('button.withdraw')!.click();
    await settle();
    http
      .expectOne('/api/applications/1')
      .flush({ error: { code: 'APPLICATION_CLOSED' } }, { status: 409, statusText: 'Conflict' });
    await settle();
    expect(el.textContent).toContain('errors.APPLICATION_CLOSED');
    http
      .expectOne('/api/me/applications/overview')
      .flush({ items: [{ ...base, status: 'approved' }], more: {}, totals: {} });
    await settle();
    expect(group('pending')).toBeNull();
    expect(group('approved')).not.toBeNull();
    expect(el.querySelector('[role="status"]')?.textContent ?? '').not.toContain('common.loading');
  });

  it('jumps between groups; live groups show 12 more at a time from the page', async () => {
    const many: MyApplicationDto[] = Array.from({ length: 30 }, (_, i) => ({
      ...base,
      id: 100 + i,
      status: 'approved' as const,
      createdAt: new Date(Date.UTC(2026, 10, 1) + i * 60_000).toISOString(),
    }));
    await create([base, ...many]);
    const nav = [...el.querySelectorAll<HTMLButtonElement>('nav.group-nav button.group-jump')];
    expect(nav.map((b) => b.dataset['status'])).toEqual(['pending', 'approved']);
    expect(nav[1]!.textContent).toContain('30');
    const approved = () => group('approved')!.querySelectorAll('[data-application-id]');
    expect(approved()).toHaveLength(12);
    const scroll = vi.fn();
    const heading = el.querySelector<HTMLElement>('#group-approved')!;
    heading.scrollIntoView = scroll;
    nav[1]!.click();
    expect(scroll).toHaveBeenCalled();
    expect(document.activeElement === heading || !document.contains(heading)).toBe(true);
    const more = () => group('approved')!.querySelector<HTMLButtonElement>('.show-more button');
    more()!.click();
    await settle();
    expect(approved()).toHaveLength(24);
    more()!.click();
    await settle();
    expect(approved()).toHaveLength(30);
    expect(more()).toBeNull();
    // Живі групи — без запитів до сервера.
    http.expectNone((r) => r.url.includes('/history'));
  });

  it('finished groups come page by page from the server; the count is the full one', async () => {
    const page = (from: number, n: number): MyApplicationDto[] =>
      Array.from({ length: n }, (_, i) => ({
        ...base,
        id: from - i,
        status: 'rejected' as const,
        createdAt: new Date(Date.UTC(2026, 10, 1) + (from - i) * 60_000).toISOString(),
      }));
    await create([base, ...page(200, 12)], { rejected: 189 }, { rejected: 20 });
    const rejected = () => group('rejected')!.querySelectorAll('[data-application-id]');
    expect(rejected()).toHaveLength(12);
    expect(group('rejected')!.querySelector('.count')!.textContent).toContain('20');
    const more = () => group('rejected')!.querySelector<HTMLButtonElement>('.show-more button');
    more()!.click();
    const req = http.expectOne(
      (r) => r.url === '/api/me/applications/history' && r.params.get('before') === '189',
    );
    expect(req.request.params.get('status')).toBe('rejected');
    req.flush({ items: page(188, 8), nextCursor: null });
    await settle();
    expect(rejected()).toHaveLength(20);
    expect(more()).toBeNull();

    // Оновлення за банером — свіжа перша сторінка, довантажене нижче лишається.
    pings.next({ gameId: 7, scope: 'applications' });
    await settle();
    el.querySelector<HTMLElement>('nri-update-banner .banner')!
      .querySelector<HTMLButtonElement>('button.refresh')!
      .click();
    await settle();
    http.expectOne('/api/me/applications/overview').flush({
      items: [base, ...page(201, 12)],
      more: { rejected: 190 },
      totals: { rejected: 21 },
    });
    await settle();
    await settle();
    expect(rejected()).toHaveLength(21);
    expect(more()).toBeNull();
  });

  it('one group — no group navigation', async () => {
    await create([base]);
    expect(el.querySelector('nav.group-nav')).toBeNull();
  });

  it('empty list shows a call to action', async () => {
    await create([]);
    expect(el.textContent).toContain('games.applications.my.empty');
    expect(el.querySelector('a[href="/"]')).not.toBeNull();
  });

  describe('live updates and badges', () => {
    const banner = () => el.querySelector<HTMLElement>('nri-update-banner .banner');

    it('an applications ping shows the banner; refresh re-reads and highlights changed cards', async () => {
      await create();
      expect(banner()).toBeNull();
      pings.next({ gameId: 7, scope: 'sessions' });
      await settle();
      expect(banner()).toBeNull();
      pings.next({ gameId: 7, scope: 'applications' });
      await settle();
      expect(banner()).not.toBeNull();
      http.expectNone('/api/me/applications/overview');
      banner()!.querySelector<HTMLButtonElement>('button.refresh')!.click();
      await settle();
      http.expectOne('/api/me/applications/overview').flush({
        items: list.map((a) => (a.id === 1 ? { ...a, status: 'rejected' as const } : a)),
        more: {},
        totals: { rejected: 1 },
      });
      await settle();
      await settle();
      expect(card$(1).classList).toContain('nri-flash');
      expect(card$(3).classList).not.toContain('nri-flash');
      expect(banner()).toBeNull();
    });

    it('a failed refresh keeps the list and the banner', async () => {
      await create();
      pings.next({ gameId: 7, scope: 'applications' });
      await settle();
      banner()!.querySelector<HTMLButtonElement>('button.refresh')!.click();
      await settle();
      http
        .expectOne('/api/me/applications/overview')
        .flush(null, { status: 500, statusText: 'Server Error' });
      await settle();
      await settle();
      expect(card$(1)).not.toBeNull();
      expect(banner()).not.toBeNull();
    });

    it('a membership change (kicked, banned) raises the banner', async () => {
      await create();
      pings.next({ gameId: 9, scope: 'members' });
      await settle();
      expect(el.parentElement!.querySelector('nri-update-banner button.refresh')).not.toBeNull();
    });

    it('withdraw quiets only applications pings', async () => {
      await create();
      dialogOpen.mockReturnValueOnce({ afterClosed: () => of(true) });
      card$(1).querySelector<HTMLButtonElement>('button.withdraw')!.click();
      await settle();
      pings.next({ gameId: 7, scope: 'applications' });
      await settle();
      expect(banner()).toBeNull();
      http.expectOne('/api/applications/1').flush({ ...list[0], status: 'withdrawn' });
      await settle();
    });

    it('shows «updated» badges and marks them viewed', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      try {
        await create(list.map((a) => (a.id === 3 ? { ...a, seen: 'updated' as const } : a)));
        expect(card$(3).querySelector('.nri-seen-badge')!.textContent).toContain(
          'live.badge.updated',
        );
        expect(card$(1).querySelector('.nri-seen-badge')).toBeNull();
        vi.runOnlyPendingTimers();
        const req = http.expectOne('/api/me/views');
        expect(req.request.body).toEqual({ entityType: 'application', ids: [3] });
        req.flush(null);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it('a former member: the second badge next to «approved» (PROD-10)', async () => {
    await create([
      { ...base, id: 41, status: 'approved', membership: 'left' },
      { ...base, id: 42, status: 'approved', membership: 'kicked' },
      { ...base, id: 43, status: 'approved', membership: 'banned' },
      { ...base, id: 44, status: 'approved', membership: 'active' },
      { ...base, id: 45, status: 'approved', membership: null },
    ]);
    const badge = (id: number) =>
      el.querySelector(`[data-application-id="${id}"] .membership`)?.textContent?.trim() ?? null;
    expect([41, 42, 43, 44, 45].map(badge)).toEqual([
      'games.applications.my.membership.left',
      'games.applications.my.membership.kicked',
      'games.applications.my.membership.banned',
      null,
      null,
    ]);
  });

  describe('«Зараз граю» й «Архів»', () => {
    const approved: MyApplicationDto = { ...base, status: 'approved', membership: 'active' };

    it('approved and still playing — «Зараз граю» (approved)', () => {
      expect(groupOf(approved)).toBe('approved');
      expect(groupOf({ ...approved, game: { ...card, status: 'paused' } })).toBe('approved');
    });

    it('left, kicked, finished or cancelled game — «Архів»', () => {
      expect(groupOf({ ...approved, membership: 'left' })).toBe('archive');
      expect(groupOf({ ...approved, membership: 'kicked' })).toBe('archive');
      expect(groupOf({ ...approved, game: { ...card, status: 'finished' } })).toBe('archive');
      expect(groupOf({ ...approved, game: { ...card, status: 'cancelled' } })).toBe('archive');
      expect(groupOf({ ...base, status: 'rejected' })).toBe('rejected');
    });

    it('the archive group goes last', async () => {
      await create([
        { ...approved, id: 5, game: { ...card, id: 11, status: 'finished' } },
        { ...approved, id: 6, gameId: 12, game: { ...card, id: 12 } },
        { ...base, id: 7, gameId: 13, status: 'rejected', game: { ...card, id: 13 } },
      ]);
      const groups = [...el.querySelectorAll('section[data-status]')].map((x) =>
        x.getAttribute('data-status'),
      );
      expect(groups).toEqual(['approved', 'rejected', 'archive']);
    });
  });

  it('«статус змінено» — лише коли рішення пізніше за подання', () => {
    expect(decidedLater({ ...base, decidedAt: null })).toBe(false);
    expect(decidedLater({ ...base, decidedAt: '2026-11-20T10:00:30.000Z' })).toBe(false);
    expect(decidedLater({ ...base, decidedAt: '2026-11-21T08:00:00.000Z' })).toBe(true);
  });
});
