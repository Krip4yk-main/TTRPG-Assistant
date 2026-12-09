import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { MatDialog } from '@angular/material/dialog';
import { provideTranslateService } from '@ngx-translate/core';
import { of, Subject } from 'rxjs';
import type {
  GameApplicationDto,
  GameApplicationsOverviewDto,
  GameDto,
  MemberDto,
} from '@nri/shared';
import uk from '../../../../assets/i18n/uk.json';
import { GM_ERRORS, GameApplications } from './game-applications';
import { BanDialog, type BanDialogData } from '../ban-dialog/ban-dialog';
import { ConfirmDialog } from '../../../shared/confirm-dialog/confirm-dialog';
import { SocketService } from '../../../core/realtime/socket.service';

const game: GameDto = {
  id: 7,
  title: 'Туман над Дніпром',
  description: '',
  system: { id: 1, name: 'D&D 5e' },
  systemOther: null,
  genreId: 1,
  gm: { publicId: 'zzzzzzzzzz', nickname: 'Gandalf', avatarUrl: null },
  format: 'online',
  city: null,
  platform: null,
  address: null,
  channelLinks: [],
  kind: 'campaign',
  startsAt: '2027-03-02T17:00:00.000Z',
  durationMinutes: 240,
  startWindowMinutes: null,
  recurrence: 'weekly',
  weekdays: [1],
  minPlayers: 1,
  maxPlayers: 2,
  priceUah: null,
  ageRating: 'none',
  experience: 'beginner',
  language: 'uk',
  sessionsEstimate: null,
  playStyles: [],
  requirements: null,
  coverUrl: null,
  applicationQuestions: ['Досвід?', 'Персонаж?'],
  customWarnings: [],
  contentWarningIds: [],
  safetyTools: [],
  lines: { warningIds: [], custom: [] },
  veils: { warningIds: [], custom: [] },
  showWhenFull: false,
  timezone: 'Europe/Kyiv',
  status: 'recruiting',
  nextSessionAt: null,
  nextSessionWindowMinutes: null,
  freeSlots: 1,
  publishedAt: '2026-11-01T10:00:00.000Z',
  startedAt: null,
  finishedAt: null,
  cancelledAt: null,
  pausedAt: null,
  pauseReason: null,
  pauseNote: null,
  createdAt: '2026-11-01T10:00:00.000Z',
  updatedAt: '2026-11-01T10:00:00.000Z',
  gmRating: null,
  closedByAdmin: false,
};

const pending: GameApplicationDto = {
  id: 11,
  gameId: 7,
  status: 'pending',
  message: 'Привіт, майстре',
  answers: ['Багато', 'Ельф'],
  questions: null,
  constraints: [
    { id: 'aaaaaaaa', text: 'Без павуків', response: null, comment: null },
    { id: 'bbbbbbbb', text: 'До 22:00', response: 'accepted', comment: null },
  ],
  cancelReason: null,
  createdAt: '2026-11-20T10:00:00.000Z',
  decidedAt: null,
  membership: null,
  applicant: { publicId: 'pppppppppp', nickname: 'Frodo', avatarUrl: null },
  meetsAgeRating: true,
  seen: 'seen',
};

const rejected: GameApplicationDto = {
  ...pending,
  id: 12,
  status: 'rejected',
  constraints: [],
  applicant: { publicId: 'qqqqqqqqqq', nickname: 'Sam', avatarUrl: null },
  decidedAt: '2026-11-21T10:00:00.000Z',
};

const member = (publicId: string): MemberDto => ({
  publicId,
  nickname: publicId,
  avatarUrl: null,
  joinedAt: '2026-11-10T10:00:00.000Z',
});

describe('GameApplications', () => {
  let fixture: ComponentFixture<GameApplications>;
  let http: HttpTestingController;
  let el: HTMLElement;
  let dialogOpen: ReturnType<typeof vi.fn>;
  const nextDialog = (result: unknown) =>
    dialogOpen.mockReturnValueOnce({ afterClosed: () => of(result) });

  const settle = async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };

  let pings: Subject<unknown>;

  async function create(
    members: MemberDto[] = [member('m1')],
    items: GameApplicationDto[] = [rejected, pending],
    more: GameApplicationsOverviewDto['more'] = {},
    totals: GameApplicationsOverviewDto['totals'] = {},
  ) {
    dialogOpen = vi.fn();
    pings = new Subject();
    await TestBed.configureTestingModule({
      imports: [GameApplications],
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
            request: vi.fn(async () => ({ ok: true, members: true })),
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
    fixture = TestBed.createComponent(GameApplications);
    fixture.componentRef.setInput('id', '7');
    el = fixture.nativeElement as HTMLElement;
    await settle();
    http.expectOne('/api/games/7').flush(game);
    http.expectOne('/api/games/7/applications/overview').flush({ items, more, totals });
    http.expectOne('/api/games/7/members').flush(members);
    await settle();
    await settle();
  }

  afterEach(() => http.verify());

  const card = (id: number) => el.querySelector<HTMLElement>(`[data-application-id="${id}"]`)!;
  const constraint = (cid: string) =>
    card(11).querySelector<HTMLElement>(`[data-constraint-id="${cid}"]`)!;
  const pick = async (cid: string, response: string) => {
    constraint(cid)
      .querySelector<HTMLInputElement>(`input[type="radio"][value="${response}"]`)!
      .click();
    await settle();
  };
  const typeComment = async (cid: string, text: string) => {
    const area = constraint(cid).querySelector<HTMLTextAreaElement>('textarea')!;
    area.value = text;
    area.dispatchEvent(new Event('input'));
    await settle();
  };
  const save = async (cid: string) => {
    constraint(cid).querySelector<HTMLButtonElement>('button.save-constraint')!.click();
    await settle();
  };

  it('shows pending first with answers paired with questions, message and constraints', async () => {
    await create();
    const ids = [...el.querySelectorAll('[data-application-id]')].map((n) =>
      n.getAttribute('data-application-id'),
    );
    expect(ids).toEqual(['11', '12']);
    const text = card(11).textContent!;
    expect(text).toContain('Frodo');
    expect(text).toContain('Досвід?');
    expect(text).toContain('Багато');
    expect(text).toContain('Персонаж?');
    expect(text).toContain('Ельф');
    expect(text).toContain('Привіт, майстре');
    expect(text).toContain('Без павуків');
    // Закриті заявки — без дій і редагування обмежень.
    expect(card(12).querySelector('button.approve')).toBeNull();
    expect(card(12).querySelector('.save-constraint')).toBeNull();
  });

  it('питання береться зі знімка заявки; без знімка — з гри з приміткою', async () => {
    const snap: GameApplicationDto = {
      ...pending,
      id: 21,
      answers: ['Відповідь'],
      questions: ['Старе питання?'],
    };
    await create([member('m1')], [snap, { ...pending, id: 22 }]);
    expect(card(21).textContent).toContain('Старе питання?');
    expect(card(21).querySelector('.questions-note')).toBeNull();
    expect(card(22).textContent).toContain('Досвід?');
    expect(card(22).querySelector('.questions-note')!.textContent).toContain(
      'games.applications.gm.questionsMayHaveChanged',
    );
  });

  it('shows an expired application as closed: own group, status label, no decisions', async () => {
    await create([member('m1')], [pending, { ...rejected, id: 13, status: 'expired' }]);
    const groups = [...el.querySelectorAll('section[data-status]')].map((s) =>
      s.getAttribute('data-status'),
    );
    expect(groups).toEqual(['pending', 'expired']);
    expect(card(13).querySelector('.status')!.textContent).toContain(
      'games.applications.status.expired',
    );
    expect(card(13).querySelector('button.approve')).toBeNull();
    expect(card(13).querySelector('.save-constraint')).toBeNull();
  });

  it('partial without a comment blocks saving; with a comment PUTs the response', async () => {
    await create();
    await pick('aaaaaaaa', 'partial');
    await save('aaaaaaaa');
    http.expectNone('/api/applications/11/constraints/aaaaaaaa');
    const area = constraint('aaaaaaaa').querySelector<HTMLTextAreaElement>('textarea')!;
    expect(area.getAttribute('aria-invalid')).toBe('true');
    expect(constraint('aaaaaaaa').textContent).toContain('games.applications.gm.commentRequired');
    expect(document.activeElement).toBe(area);

    await typeComment('aaaaaaaa', 'Лише згадки');
    await save('aaaaaaaa');
    const req = http.expectOne('/api/applications/11/constraints/aaaaaaaa');
    expect(req.request.method).toBe('PUT');
    expect(req.request.body).toEqual({ response: 'partial', comment: 'Лише згадки' });
    req.flush({
      ...pending,
      constraints: [
        { id: 'aaaaaaaa', text: 'Без павуків', response: 'partial', comment: 'Лише згадки' },
        pending.constraints[1],
      ],
    });
    await settle();
    expect(el.textContent).toContain('games.applications.gm.responseSaved');
  });

  it('approve within the limit POSTs right away and moves the card to approved', async () => {
    await create();
    card(11).querySelector<HTMLButtonElement>('button.approve')!.click();
    await settle();
    expect(dialogOpen).not.toHaveBeenCalled();
    http
      .expectOne('/api/applications/11/approve')
      .flush({ ...pending, status: 'approved', decidedAt: '2026-11-25T10:00:00.000Z' });
    await settle();
    expect(card(11).closest('section')!.getAttribute('data-status')).toBe('approved');
    // Обмеження затвердженої заявки ще можна редагувати.
    expect(card(11).querySelector('.save-constraint')).not.toBeNull();
  });

  it('approving beyond the maximum shows a warning and asks first', async () => {
    await create([member('m1'), member('m2')]);
    expect(el.querySelector('.full-warning')).not.toBeNull();
    nextDialog(false);
    card(11).querySelector<HTMLButtonElement>('button.approve')!.click();
    await settle();
    expect(dialogOpen).toHaveBeenCalledWith(
      ConfirmDialog,
      expect.objectContaining({
        data: expect.objectContaining({
          title: 'games.applications.gm.confirmOverMax.title',
          params: { count: 2, max: 2 },
        }),
      }),
    );
    http.expectNone('/api/applications/11/approve');

    nextDialog(true);
    card(11).querySelector<HTMLButtonElement>('button.approve')!.click();
    await settle();
    http.expectOne('/api/applications/11/approve').flush({ ...pending, status: 'approved' });
    await settle();
  });

  it('reject asks for confirmation, then POSTs', async () => {
    await create();
    nextDialog(false);
    card(11).querySelector<HTMLButtonElement>('button.reject')!.click();
    await settle();
    http.expectNone('/api/applications/11/reject');
    nextDialog(true);
    card(11).querySelector<HTMLButtonElement>('button.reject')!.click();
    await settle();
    http.expectOne('/api/applications/11/reject').flush({ ...pending, status: 'rejected' });
    await settle();
    expect(card(11).closest('section')!.getAttribute('data-status')).toBe('rejected');
    expect(el.textContent).toContain('games.applications.gm.rejected');
  });

  describe('ban', () => {
    const open = async () => {
      card(11).querySelector<HTMLButtonElement>('button.ban')!.click();
      await settle();
    };
    /** Діалог, що надсилає запит сам (як справжній) і закривається з його результатом. */
    const dialogSending = (scope: 'game' | 'all') => {
      const closed = new Subject<unknown>();
      dialogOpen.mockImplementationOnce((_: unknown, config: { data: BanDialogData }) => {
        config.data.send(scope).then(
          (application) => closed.next({ scope, application }),
          () => closed.next(undefined),
        );
        return { afterClosed: () => closed };
      });
    };

    it('the button comes last, only for pending applications', async () => {
      await create();
      const buttons = [...card(11).querySelectorAll('.actions button')];
      expect(buttons.map((b) => b.className.match(/approve|reject|ban/)![0])).toEqual([
        'approve',
        'reject',
        'ban',
      ]);
      expect(card(12).querySelector('button.ban')).toBeNull();
    });

    it('cancel sends nothing', async () => {
      await create();
      nextDialog(undefined);
      await open();
      expect(dialogOpen).toHaveBeenCalledWith(
        BanDialog,
        expect.objectContaining({
          data: expect.objectContaining({ name: 'Frodo', publicId: 'pppppppppp' }),
        }),
      );
      http.expectNone('/api/applications/11/ban');
    });

    it('POSTs the chosen scope; the application moves to rejected', async () => {
      await create();
      dialogSending('all');
      await open();
      const req = http.expectOne('/api/applications/11/ban');
      expect(req.request.body).toEqual({ scope: 'all' });
      req.flush({ ...pending, status: 'rejected' });
      await settle();
      await settle();
      expect(card(11).closest('section')!.getAttribute('data-status')).toBe('rejected');
      expect(el.textContent).toContain('games.applications.gm.ban.done.all');
      expect(document.activeElement).toBe(el.querySelector('.message-area'));
    });

    it('409 (closed meanwhile): the page reloads under the dialog, focus is kept', async () => {
      await create();
      dialogSending('game');
      await open();
      http
        .expectOne('/api/applications/11/ban')
        .flush({ error: { code: 'APPLICATION_CLOSED' } }, { status: 409, statusText: 'x' });
      await settle();
      http.expectOne('/api/games/7').flush(game);
      http
        .expectOne('/api/games/7/applications/overview')
        .flush({ items: [{ ...pending, status: 'withdrawn' }], more: {}, totals: {} });
      http.expectOne('/api/games/7/members').flush([]);
      await settle();
      await settle();
      expect(card(11).closest('section')!.getAttribute('data-status')).toBe('withdrawn');
      expect(document.activeElement).toBe(el.querySelector('h1'));
    });
  });

  it('after a decision focus moves to the next pending card, else to the message', async () => {
    dialogOpen = vi.fn();
    const second: GameApplicationDto = {
      ...pending,
      id: 13,
      constraints: [],
      createdAt: '2026-11-21T10:00:00.000Z',
      applicant: { publicId: 'rrrrrrrrrr', nickname: 'Pippin', avatarUrl: null },
    };
    await TestBed.configureTestingModule({
      imports: [GameApplications],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        provideTranslateService(),
        { provide: MatDialog, useValue: { open: dialogOpen } },
      ],
    }).compileComponents();
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(GameApplications);
    fixture.componentRef.setInput('id', '7');
    el = fixture.nativeElement as HTMLElement;
    await settle();
    http.expectOne('/api/games/7').flush(game);
    http
      .expectOne('/api/games/7/applications/overview')
      .flush({ items: [pending, second], more: {}, totals: {} });
    http.expectOne('/api/games/7/members').flush([]);
    await settle();
    await settle();

    card(11).querySelector<HTMLButtonElement>('button.approve')!.click();
    await settle();
    http.expectOne('/api/applications/11/approve').flush({ ...pending, status: 'approved' });
    await settle();
    expect(document.activeElement).toBe(card(13));

    nextDialog(true);
    card(13).querySelector<HTMLButtonElement>('button.reject')!.click();
    await settle();
    http.expectOne('/api/applications/13/reject').flush({ ...second, status: 'rejected' });
    await settle();
    expect(document.activeElement).toBe(el.querySelector('.message-area'));
  });

  it('approving with unsaved constraint responses warns in the confirmation', async () => {
    await create();
    await pick('aaaaaaaa', 'cannot_guarantee');
    nextDialog(false);
    card(11).querySelector<HTMLButtonElement>('button.approve')!.click();
    await settle();
    expect(dialogOpen).toHaveBeenCalledWith(
      ConfirmDialog,
      expect.objectContaining({
        data: expect.objectContaining({ title: 'games.applications.gm.confirmUnsaved.title' }),
      }),
    );
    http.expectNone('/api/applications/11/approve');
  });

  it('over the maximum with unsaved responses: one confirmation with an extra warning', async () => {
    await create([member('m1'), member('m2')]);
    await pick('aaaaaaaa', 'cannot_guarantee');
    nextDialog(false);
    card(11).querySelector<HTMLButtonElement>('button.approve')!.click();
    await settle();
    expect(dialogOpen).toHaveBeenCalledTimes(1);
    expect(dialogOpen).toHaveBeenCalledWith(
      ConfirmDialog,
      expect.objectContaining({
        data: expect.objectContaining({
          title: 'games.applications.gm.confirmOverMax.title',
          note: 'games.applications.gm.unsavedNote',
        }),
      }),
    );
  });

  it('the reject confirmation names a deleted applicant «deleted user»', async () => {
    await create();
    fixture.componentInstance['items'].update((list) =>
      (list ?? []).map((a) => ({ ...a, applicant: { ...a.applicant, nickname: null } })),
    );
    await settle();
    nextDialog(false);
    card(11).querySelector<HTMLButtonElement>('button.reject')!.click();
    await settle();
    expect(dialogOpen).toHaveBeenCalledWith(
      ConfirmDialog,
      expect.objectContaining({
        data: expect.objectContaining({ params: { name: 'user.deleted' } }),
      }),
    );
  });

  describe('live updates and badges', () => {
    const banner = () => el.querySelector<HTMLElement>('nri-update-banner .banner');
    const card = (id: number) => el.querySelector<HTMLElement>(`[data-application-id="${id}"]`)!;

    it('a membership change (left, kicked) raises the banner; own approval does not', async () => {
      await create([member('m1')], [pending]);
      const banner = () => el.parentElement!.querySelector('nri-update-banner button.refresh');
      const socket = TestBed.inject(SocketService) as unknown as {
        request: ReturnType<typeof vi.fn>;
      };
      // Вихід гравця майстер чує лише в кімнаті гри.
      expect(socket.request).toHaveBeenCalledWith('game.watch', { gameId: 7 });
      card(11).querySelector<HTMLButtonElement>('button.approve')!.click();
      await settle();
      pings.next({ gameId: 7, scope: 'members' });
      http
        .expectOne('/api/applications/11/approve')
        .flush({ ...pending, status: 'approved', membership: 'active' });
      pings.next({ gameId: 7, scope: 'members' });
      await settle();
      expect(banner()).toBeNull();

      vi.setSystemTime(Date.now() + 10_000);
      pings.next({ gameId: 8, scope: 'members' });
      await settle();
      expect(banner()).toBeNull();
      pings.next({ gameId: 7, scope: 'members' });
      await settle();
      expect(banner()).not.toBeNull();
    });

    it('only this game applications pings raise the banner; refresh highlights the changed card', async () => {
      await create();
      pings.next({ gameId: 8, scope: 'applications' });
      await settle();
      expect(banner()).toBeNull();
      pings.next({ gameId: 7, scope: 'applications' });
      await settle();
      expect(banner()).not.toBeNull();
      banner()!.querySelector<HTMLButtonElement>('button.refresh')!.click();
      await settle();
      http.expectOne('/api/games/7').flush(game);
      http
        .expectOne('/api/games/7/applications/overview')
        .flush({ items: [rejected, { ...pending, message: 'Змінено' }], more: {}, totals: {} });
      http.expectOne('/api/games/7/members').flush([member('m1')]);
      await settle();
      await settle();
      expect(card(pending.id).classList).toContain('nri-flash');
      expect(card(rejected.id).classList).not.toContain('nri-flash');
      expect(banner()).toBeNull();
    });

    it('shows «new» on unseen applications and marks them viewed', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      try {
        await create([member('m1')], [rejected, { ...pending, seen: 'new' }]);
        expect(card(pending.id).querySelector('.nri-seen-badge')!.textContent).toContain(
          'live.badge.new',
        );
        expect(card(rejected.id).querySelector('.nri-seen-badge')).toBeNull();
        vi.runOnlyPendingTimers();
        const req = http.expectOne('/api/me/views');
        expect(req.request.body).toEqual({ entityType: 'application', ids: [pending.id] });
        req.flush(null);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('errors of approve / reject are written for the GM (PROD-6)', () => {
    const alert = () => el.querySelector('.message-area [role="alert"]')!.textContent;
    const failWith = async (action: 'approve' | 'reject', code: string) => {
      if (action === 'reject') nextDialog(true);
      card(11).querySelector<HTMLButtonElement>(`button.${action}`)!.click();
      await settle();
      http
        .expectOne(`/api/applications/11/${action}`)
        .flush({ error: { code } }, { status: 409, statusText: 'Conflict' });
      await settle();
      http.expectOne('/api/games/7').flush(game);
      http
        .expectOne('/api/games/7/applications/overview')
        .flush({ items: [rejected, pending], more: {}, totals: {} });
      http.expectOne('/api/games/7/members').flush([member('m1')]);
      await settle();
    };

    for (const code of GM_ERRORS) {
      it(`${code}: the GM's own text`, async () => {
        await create();
        await failWith('approve', code);
        expect(alert()).toContain(`games.applications.gm.errors.${code}`);
      });
    }

    it('reject too', async () => {
      await create();
      await failWith('reject', 'APPLICATION_CLOSED');
      expect(alert()).toContain('games.applications.gm.errors.APPLICATION_CLOSED');
    });

    it('other codes fall back to the common texts', async () => {
      await create();
      await failWith('approve', 'RATE_LIMITED');
      expect(alert()!.trim()).toBe('errors.RATE_LIMITED');
    });

    it('every own code has a text in uk.json, and no extra texts', () => {
      expect(Object.keys(uk.games.applications.gm.errors).sort()).toEqual([...GM_ERRORS].sort());
    });
  });

  describe('membership of an approved applicant (PROD-10)', () => {
    const approved = (membership: GameApplicationDto['membership']): GameApplicationDto => ({
      ...pending,
      status: 'approved',
      membership,
    });
    const badge = () => card(11).querySelector('.membership');

    for (const m of ['left', 'kicked', 'banned'] as const) {
      it(`${m}: a second badge, constraint answers are read-only`, async () => {
        await create([], [approved(m)]);
        expect(badge()!.textContent).toContain(`games.applications.gm.membership.${m}`);
        expect(card(11).querySelector('.status')!.textContent).toContain(
          'games.applications.status.approved',
        );
        expect(card(11).querySelector('fieldset')).toBeNull();
        expect(card(11).textContent).toContain('Без павуків');
        expect(card(11).textContent).toContain('games.applications.constraintResponse.accepted');
      });
    }

    for (const m of ['active', null] as const) {
      it(`${m}: no second badge, constraint answers stay editable`, async () => {
        await create([], [approved(m)]);
        expect(badge()).toBeNull();
        expect(card(11).querySelectorAll('fieldset')).toHaveLength(2);
      });
    }
  });

  it('reviewed applications come page by page, newest first; the count is the full one', async () => {
    const old = (id: number, minute: number): GameApplicationDto => ({
      ...rejected,
      id,
      createdAt: new Date(Date.UTC(2026, 10, 1, 10, minute)).toISOString(),
    });
    await create(
      [member('m1')],
      [pending, old(50, 50), old(49, 49)],
      { rejected: 49 },
      { rejected: 4 },
    );
    const group = () => el.querySelector<HTMLElement>('section.group[data-status="rejected"]')!;
    const ids = () =>
      [...group().querySelectorAll<HTMLElement>('[data-application-id]')].map((e) =>
        Number(e.dataset['applicationId']),
      );
    expect(group().querySelector('.count')!.textContent).toContain('4');
    expect(ids()).toEqual([50, 49]);
    group().querySelector<HTMLButtonElement>('nri-load-more button')!.click();
    const req = http.expectOne(
      (r) => r.url === '/api/games/7/applications/history' && r.params.get('before') === '49',
    );
    expect(req.request.params.get('status')).toBe('rejected');
    req.flush({ items: [old(48, 48), old(47, 47)], nextCursor: null });
    await settle();
    expect(ids()).toEqual([50, 49, 48, 47]);
    expect(group().querySelector('nri-load-more')).toBeNull();
  });
});
