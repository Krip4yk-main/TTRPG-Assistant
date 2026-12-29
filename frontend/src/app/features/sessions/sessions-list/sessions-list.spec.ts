import { Component, input } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { MatDialog } from '@angular/material/dialog';
import { provideRouter } from '@angular/router';
import { provideTranslateService } from '@ngx-translate/core';
import { of, Subject } from 'rxjs';
import type { MeDto, SessionDto } from '@nri/shared';
import { SessionsList } from './sessions-list';
import { SUPPORT_PAGE_URL } from '../../../core/support/support';
import { AuthStore } from '../../../core/auth/auth.store';
import { SocketService } from '../../../core/realtime/socket.service';
import { formatDateTime, formatWindow } from '../../../core/i18n/dates';
import { ExtendSessionDialog } from '../session-actions/extend-session-dialog';
import { FinishSessionDialog, PIN_FIRST } from '../finish-session-dialog/finish-session-dialog';
import { PinTimeDialog } from '../../scheduling/pin-time-dialog/pin-time-dialog';
import { RescheduleDialog } from '../session-actions/reschedule-dialog';
import { CancelSessionDialog } from '../session-actions/cancel-session-dialog';
import { ConfirmDialog } from '../../../shared/confirm-dialog/confirm-dialog';
import { SessionSummaryDialog } from '../session-actions/session-summary-dialog';
import { ReplacementCall } from '../replacement-call/replacement-call';

/* eslint-disable-next-line no-restricted-syntax -- заглушка «Покликати на заміну» (своя перевірка — у її тестах) */
@Component({ selector: 'nri-replacement-call', template: '<span class="replacement-stub"></span>' })
class ReplacementCallStub {
  readonly sessionId = input.required<number>();
}

const me = {
  id: 1,
  publicId: 'abcdefghjk',
  nickname: 'Frodo',
  avatarUrl: null,
  birthDate: '1990-01-01',
  role: 'user',
  status: 'active',
  timezone: 'Europe/Warsaw',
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

const base: SessionDto = {
  id: 0,
  gameId: 3,
  startsAt: '',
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
};
const done: SessionDto = {
  ...base,
  id: 1,
  startsAt: '2026-11-01T17:00:00.000Z',
  status: 'done',
  summary: 'Знайшли карту',
  doneAt: '2026-11-01T21:00:00.000Z',
};
const started: SessionDto = { ...base, id: 2, startsAt: '2026-11-20T17:00:00.000Z' };
const upcoming: SessionDto = {
  ...base,
  id: 3,
  startsAt: '2027-03-02T17:00:00.000Z',
  rescheduled: true,
};
const cancelled: SessionDto = {
  ...base,
  id: 4,
  startsAt: '2027-03-09T17:00:00.000Z',
  status: 'cancelled',
  cancelReason: 'Майстер у відпустці',
};
const all = [done, started, upcoming, cancelled];

describe('SessionsList', () => {
  let fixture: ComponentFixture<SessionsList>;
  let http: HttpTestingController;
  let el: HTMLElement;
  let dialogOpen: ReturnType<typeof vi.fn>;
  let changed: ReturnType<typeof vi.fn<() => void>>;

  const settle = async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };

  async function create(
    isGm: boolean,
    manageable = true,
    list: SessionDto[] = all,
    rateable = false,
    paused = false,
    headers: Record<string, string> = {},
    oneshot = false,
  ) {
    dialogOpen = vi.fn();
    changed = vi.fn<() => void>();
    TestBed.overrideComponent(SessionsList, {
      remove: { imports: [ReplacementCall] },
      add: { imports: [ReplacementCallStub] },
    });
    await TestBed.configureTestingModule({
      imports: [SessionsList],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideTranslateService(),
        provideRouter([]),
        { provide: MatDialog, useValue: { open: dialogOpen } },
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
    fixture = TestBed.createComponent(SessionsList);
    fixture.componentRef.setInput('gameId', 3);
    fixture.componentRef.setInput('timezone', 'Europe/Kyiv');
    fixture.componentRef.setInput('isGm', isGm);
    fixture.componentRef.setInput('manageable', manageable);
    fixture.componentRef.setInput('rateable', rateable);
    fixture.componentRef.setInput('paused', paused);
    fixture.componentRef.setInput('oneshot', oneshot);
    fixture.componentInstance.changed.subscribe(() => changed());
    el = fixture.nativeElement as HTMLElement;
    await settle();
    http.expectOne('/api/games/3/sessions').flush(list, { headers });
    await settle();
    // Більшість тестів — про рядки сесій: розгортаємо повний список (згортання — окремо нижче).
    if (autoExpand) {
      el.querySelector<HTMLButtonElement>('.show-all[aria-expanded="false"]')?.click();
      await settle();
    }
  }

  let autoExpand = true;
  beforeEach(() => (autoExpand = true));
  afterEach(() => http.verify());

  describe('collapsed list (only the nearest session by default)', () => {
    const at = (id: number, startsAt: string, patch: Partial<SessionDto> = {}): SessionDto => ({
      ...base,
      id,
      startsAt,
      ...patch,
    });
    const ids = () =>
      [...el.querySelectorAll<HTMLElement>('[data-session-id]')].map((r) =>
        Number(r.dataset['sessionId']),
      );
    const toggle = () => el.querySelector<HTMLButtonElement>('.show-all');
    const past1 = at(11, '2026-10-01T17:00:00.000Z', { status: 'done', doneAt: null });
    const past2 = at(12, '2026-10-08T17:00:00.000Z', { status: 'done', doneAt: null });
    const next = at(21, '2027-03-02T17:00:00.000Z');
    const later = at(22, '2027-03-09T17:00:00.000Z');
    const latest = at(23, '2027-03-16T17:00:00.000Z');

    beforeEach(() => (autoExpand = false));

    it('shows the nearest session; «All sessions» reveals the rest and collapses back', async () => {
      await create(false, true, [past1, past2, next, later, latest]);
      expect(ids()).toEqual([21]);
      expect(toggle()!.getAttribute('aria-expanded')).toBe('false');
      expect(toggle()!.textContent).toContain('sessions.showAll.both');
      toggle()!.click();
      await settle();
      expect(ids()).toEqual([21, 22, 23, 12, 11]);
      expect(toggle()!.getAttribute('aria-expanded')).toBe('true');
      expect(toggle()!.textContent).toContain('sessions.collapse');
      toggle()!.click();
      await settle();
      expect(ids()).toEqual([21]);
    });

    it('cancelled sessions before the nearest one stay; a running or unfinished one too', async () => {
      const cancelledSoon = at(20, '2027-02-23T17:00:00.000Z', { status: 'cancelled' });
      await create(true, true, [past1, started, cancelledSoon, next, later]);
      expect(ids()).toEqual([20, 21, 2]);
      expect(toggle()!.textContent).toContain('sessions.showAll.both');
      // Гравцеві давно не завершена сесія ні до чого — лише найближча.
      TestBed.resetTestingModule();
      await create(false, true, [past1, started, cancelledSoon, next, later]);
      expect(ids()).toEqual([20, 21]);
    });

    it('a session in progress stays visible to a member', async () => {
      const now = at(30, new Date(Date.now() - 30 * 60_000).toISOString());
      await create(false, true, [past1, now, next, later]);
      expect(ids()).toEqual([21, 30]);
    });

    it('nothing ahead — the latest past session; nothing hidden — no button', async () => {
      await create(false, true, [past1, past2]);
      expect(ids()).toEqual([12]);
      expect(toggle()!.textContent).toContain('sessions.showAll.past');
      TestBed.resetTestingModule();
      await create(false, true, [next]);
      expect(ids()).toEqual([21]);
      expect(toggle()).toBeNull();
    });

    it('only future sessions hidden — the label counts just them', async () => {
      await create(false, true, [next, later]);
      expect(toggle()!.textContent).toContain('sessions.showAll.upcoming');
    });
  });

  describe('rate link', () => {
    const day = 24 * 60 * 60 * 1000;
    const recent: SessionDto = {
      ...done,
      id: 7,
      startsAt: new Date(Date.now() - 2 * day).toISOString(),
      doneAt: new Date(Date.now() - 2 * day + 3 * 60 * 60 * 1000).toISOString(),
    };
    const old: SessionDto = {
      ...done,
      id: 8,
      startsAt: new Date(Date.now() - 20 * day).toISOString(),
      doneAt: new Date(Date.now() - 15 * day).toISOString(),
    };
    const rateLink = (id: number) => row(id)!.querySelector<HTMLAnchorElement>('a.rate-link');

    it('done campaign session within 14 days links to the session rating page', async () => {
      await create(false, true, [recent, old, upcoming], true);
      expect(rateLink(7)!.getAttribute('href')).toBe('/games/3/rate?session=7');
      expect(rateLink(7)!.getAttribute('aria-label')).toBe('ratings.sessionLinkAria');
      // Вікно минуло, і майбутня сесія — без посилання; запитів цілей на кожну сесію немає.
      expect(rateLink(8)).toBeNull();
      expect(rateLink(3)).toBeNull();
      http.expectNone((r) => r.url.includes('/ratings'));
    });

    it('a done session without doneAt falls back to its start for the 14-day window', async () => {
      const legacy: SessionDto = { ...recent, id: 9, doneAt: null };
      const legacyOld: SessionDto = { ...old, id: 10, doneAt: null };
      await create(false, true, [legacy, legacyOld], true);
      expect(rateLink(9)!.getAttribute('href')).toBe('/games/3/rate?session=9');
      expect(rateLink(10)).toBeNull();
    });

    it('the GM gets the link too; a oneshot (not rateable) does not', async () => {
      await create(true, true, [recent], true);
      expect(rateLink(7)).not.toBeNull();
      TestBed.resetTestingModule();
      await create(false, true, [recent], false);
      expect(rateLink(7)).toBeNull();
    });
  });

  const row = (id: number) => el.querySelector<HTMLElement>(`[data-session-id="${id}"]`);
  const buttons = (id: number) =>
    [...row(id)!.querySelectorAll<HTMLButtonElement>('button[data-action]')].map(
      (b) => b.dataset['action'],
    );

  describe('earlier sessions (PROD-4)', () => {
    const URL = '/api/games/3/sessions';
    const EARLIER = `${URL}/earlier`;
    const old = (id: number, day: string): SessionDto => ({
      ...done,
      id,
      startsAt: `2026-0${day}T17:00:00.000Z`,
      summary: null,
    });
    const e1 = old(21, '9-20');
    const e2 = old(22, '9-13');
    const e3 = old(23, '9-06');
    const e4 = old(24, '8-30');
    const headers = { 'X-Sessions-Earlier': '1' };
    const button = () => el.querySelector<HTMLButtonElement>('.show-earlier');
    const past = () =>
      [...el.querySelectorAll<HTMLElement>('.past [data-session-id]')].map((n) =>
        Number(n.dataset['sessionId']),
      );
    const expectEarlier = () => http.expectOne((r) => r.url === EARLIER);

    async function open(isGm = false, list: SessionDto[] = all) {
      await create(isGm, true, list, false, false, headers);
    }
    async function showFirstPage(isGm = false) {
      await open(isGm);
      document.body.append(el);
      button()!.click();
      await settle();
      const req = expectEarlier();
      expect(req.request.params.get('cursor')).toBeNull();
      expect(req.request.params.get('limit')).toBe('20');
      req.flush({ items: [e1, e2], nextCursor: 'c1' });
      await settle();
      await settle();
    }

    it('no button without earlier sessions (and from an old server)', async () => {
      await create(false);
      expect(button()).toBeNull();
    });

    it('shows pages below the list, focuses the first added row, hides the button at the end', async () => {
      await showFirstPage();
      expect(past()).toEqual([2, 1, 21, 22]);
      expect(document.activeElement).toBe(row(21));
      button()!.click();
      button()!.click();
      await settle();
      const req = expectEarlier();
      expect(req.request.params.get('cursor')).toBe('c1');
      req.flush({ items: [e3], nextCursor: null });
      await settle();
      expect(past()).toEqual([2, 1, 21, 22, 23]);
      expect(button()).toBeNull();
    });

    it('a game with only earlier sessions is not «empty»', async () => {
      await open(false, []);
      expect(el.textContent).not.toContain('sessions.empty');
      expect(button()).not.toBeNull();
    });

    it('an error keeps the list and the button; the next click retries', async () => {
      await open();
      button()!.click();
      await settle();
      expectEarlier().flush({ error: { code: 'INTERNAL' } }, { status: 500, statusText: 'x' });
      await settle();
      expect(el.querySelector('.earlier [role="alert"]')!.textContent).toContain(
        'sessions.earlierError',
      );
      expect(past()).toEqual([2, 1]);
      button()!.click();
      await settle();
      expect(el.querySelector('.earlier [role="alert"]')).toBeNull();
      expectEarlier().flush({ items: [e1], nextCursor: null });
      await settle();
      expect(past()).toEqual([2, 1, 21]);
    });

    it('a realtime reload refetches the loaded pages: nothing dropped, duplicated or stale', async () => {
      await showFirstPage();
      const reload = fixture.componentInstance.reload(true);
      // Сесія 21 — і в списку (перекриття), 25 — постаріла зі списку, 22 — уже з підсумком.
      http.expectOne(URL).flush([e1, done, upcoming], { headers });
      await settle();
      expectEarlier().flush({
        items: [e1, old(25, '9-18'), { ...e2, summary: 'Підсумок' }],
        nextCursor: 'c9',
      });
      await reload;
      await settle();
      expect(past()).toEqual([1, 21, 25, 22]);
      expect(row(22)!.textContent).toContain('Підсумок');
      button()!.click();
      await settle();
      const next = expectEarlier();
      expect(next.request.params.get('cursor')).toBe('c9');
      next.flush({ items: [], nextCursor: null });
      await settle();
      expect(button()).toBeNull();
    });

    it('the reload goes as deep as what was shown', async () => {
      await showFirstPage();
      const reload = fixture.componentInstance.reload();
      http.expectOne(URL).flush(all, { headers });
      await settle();
      // Нові раніші відсунули 22 за першу сторінку — беремо далі.
      const first = expectEarlier();
      expect(first.request.params.get('limit')).toBe('20');
      first.flush({ items: [old(26, '9-27'), e1], nextCursor: 'p1' });
      await settle();
      const second = expectEarlier();
      expect(second.request.params.get('cursor')).toBe('p1');
      second.flush({ items: [e2], nextCursor: 'p2' });
      expect(await reload).toBe(true);
      await settle();
      expect(past()).toEqual([2, 1, 26, 21, 22]);
    });

    it('20 shown stay 20 plus the newly closed; the next page continues from the trimmed tail', async () => {
      const many = Array.from({ length: 45 }, (_, i) => ({
        ...done,
        id: 200 - i,
        startsAt: new Date(Date.UTC(2026, 8, 30, 17) - i * 86_400_000).toISOString(),
        summary: null,
      }));
      const flashed = () =>
        [...el.querySelectorAll<HTMLElement>('.nri-flash')].map((n) =>
          Number(n.dataset['sessionId']),
        );
      const cursorOf = (s: SessionDto) => `${Date.parse(s.startsAt)}_${s.id}`;
      await open(false, [done]);
      button()!.click();
      await settle();
      expectEarlier().flush({ items: many.slice(0, 20), nextCursor: cursorOf(many[19]!) });
      await settle();
      // Щойно закрита (раніше її тут не було) — перед усіма; остання з 20 — на другій сторінці.
      const closed: SessionDto = { ...old(300, '10-10'), startsAt: '2026-10-10T17:00:00.000Z' };
      const reload = fixture.componentInstance.reload(true);
      http.expectOne(URL).flush([done], { headers });
      await settle();
      const first = expectEarlier();
      expect(first.request.params.get('limit')).toBe('20');
      first.flush({ items: [closed, ...many.slice(0, 19)], nextCursor: cursorOf(many[18]!) });
      await settle();
      const second = expectEarlier();
      second.flush({ items: many.slice(19, 39), nextCursor: cursorOf(many[38]!) });
      expect(await reload).toBe(true);
      await settle();
      expect(past()).toEqual([1, 300, ...many.slice(0, 20).map((s) => s.id)]);
      expect(flashed()).toEqual([300]);
      button()!.click();
      await settle();
      const next = expectEarlier();
      expect(next.request.params.get('cursor')).toBe(cursorOf(many[19]!));
      next.flush({ items: many.slice(20, 40), nextCursor: cursorOf(many[39]!) });
      await settle();
      expect(past()).toEqual([1, 300, ...many.slice(0, 40).map((s) => s.id)]);
      // 41 показана — одним запитом на 41.
      const again = fixture.componentInstance.reload();
      http.expectOne(URL).flush([done], { headers });
      await settle();
      const one = expectEarlier();
      expect(one.request.params.get('limit')).toBe('41');
      one.flush({ items: [closed, ...many.slice(0, 40)], nextCursor: cursorOf(many[39]!) });
      await again;
      await settle();
      expect(past()).toHaveLength(42);
      expect(button()).not.toBeNull();
    });

    it('a row gone at the floor, the end of the history and an emptied tail stay consistent', async () => {
      await showFirstPage();
      // 22 (межа) зникла, 23 ще не показували.
      const reload = fixture.componentInstance.reload(true);
      http.expectOne(URL).flush(all, { headers });
      await settle();
      expectEarlier().flush({ items: [e1, e3], nextCursor: null });
      await reload;
      await settle();
      expect(past()).toEqual([2, 1, 21]);
      button()!.click();
      await settle();
      const next = expectEarlier();
      expect(next.request.params.get('cursor')).toBe(`${Date.parse(e1.startsAt)}_21`);
      next.flush({ items: [e3], nextCursor: null });
      await settle();
      expect(past()).toEqual([2, 1, 21, 23]);
      expect(button()).toBeNull();
      // Усі показані зникли, лишились давніші — кнопка знову з початку.
      const emptied = fixture.componentInstance.reload();
      http.expectOne(URL).flush(all, { headers });
      await settle();
      expectEarlier().flush({ items: [e4], nextCursor: null });
      await emptied;
      await settle();
      expect(past()).toEqual([2, 1]);
      button()!.click();
      await settle();
      const fromTop = expectEarlier();
      expect(fromTop.request.params.get('cursor')).toBeNull();
      fromTop.flush({ items: [e4], nextCursor: null });
      await settle();
      expect(past()).toEqual([2, 1, 24]);
    });

    it('a failed refetch keeps the loaded earlier sessions and reports the failure', async () => {
      await showFirstPage();
      const reload = fixture.componentInstance.reload();
      http.expectOne(URL).flush([done, upcoming], { headers });
      await settle();
      expectEarlier().flush({ error: { code: 'INTERNAL' } }, { status: 500, statusText: 'x' });
      expect(await reload).toBe(false);
      await settle();
      expect(past()).toEqual([1, 21, 22]);
    });

    it('a page requested before a reload is asked again from the fresh state', async () => {
      await showFirstPage();
      button()!.click();
      await settle();
      const stale = expectEarlier();
      const reload = fixture.componentInstance.reload();
      stale.flush({ items: [e3], nextCursor: 'stale' });
      await settle();
      http.expectOne(URL).flush(all, { headers });
      await settle();
      expectEarlier().flush({ items: [e1, e2], nextCursor: 'fresh' });
      await reload;
      await settle();
      const again = expectEarlier();
      expect(again.request.params.get('cursor')).toBe('fresh');
      again.flush({ items: [e3, e4], nextCursor: null });
      await settle();
      expect(past()).toEqual([2, 1, 21, 22, 23, 24]);
    });

    it('an old session just finished stays visible among the earlier ones', async () => {
      const forgotten: SessionDto = { ...e2, status: 'scheduled', doneAt: null };
      await open(true, [forgotten, done]);
      document.body.append(el);
      expect(buttons(22)).toEqual(['finish', 'extend', 'reschedule', 'cancel']);
      dialogOpen.mockReturnValueOnce({ afterClosed: () => of(e2) });
      row(22)!.querySelector<HTMLButtonElement>('button[data-action="finish"]')!.click();
      await settle();
      http.expectOne(URL).flush([done], { headers });
      await settle();
      const deep = expectEarlier();
      expect(deep.request.params.get('limit')).toBe('100');
      deep.flush({ items: [e1, e2, e3], nextCursor: null });
      await settle();
      await settle();
      // До цілі включно; давніше — за кнопкою.
      expect(past()).toEqual([1, 21, 22]);
      expect(button()).not.toBeNull();
      expect(buttons(22)).toEqual(['edit']);
      expect(document.activeElement).toBe(row(22));
    });

    it('the earlier pages cannot be refetched after finishing: the row stays, with the fresh state', async () => {
      const forgotten: SessionDto = { ...e2, status: 'scheduled', doneAt: null };
      await open(true, [forgotten, done]);
      dialogOpen.mockReturnValueOnce({ afterClosed: () => of(e2) });
      row(22)!.querySelector<HTMLButtonElement>('button[data-action="finish"]')!.click();
      await settle();
      http.expectOne(URL).flush([done], { headers });
      await settle();
      expectEarlier().flush({ error: { code: 'INTERNAL' } }, { status: 500, statusText: 'x' });
      await settle();
      await settle();
      expect(past()).toEqual([1, 22]);
      expect(row(22)!.querySelector('.status')!.getAttribute('data-status')).toBe('done');
      // Сторінки ще не завантажено — кнопка лишається, повтору рядка немає.
      button()!.click();
      await settle();
      expectEarlier().flush({ items: [e1, e2], nextCursor: 'c1' });
      await settle();
      expect(past()).toEqual([1, 21, 22]);
      // І наступне оновлення рядка не губить.
      const reload = fixture.componentInstance.reload();
      http.expectOne(URL).flush([done], { headers });
      await settle();
      expectEarlier().flush({ items: [e1, e2], nextCursor: 'c1' });
      await reload;
      await settle();
      expect(past()).toEqual([1, 21, 22]);
    });

    it('a kept row is a target of the next reload', async () => {
      const forgotten: SessionDto = { ...e2, status: 'scheduled', doneAt: null };
      await open(true, [forgotten, done]);
      dialogOpen.mockReturnValueOnce({ afterClosed: () => of(e2) });
      row(22)!.querySelector<HTMLButtonElement>('button[data-action="finish"]')!.click();
      await settle();
      http.expectOne(URL).flush([done], { headers });
      await settle();
      expectEarlier().flush({ error: { code: 'INTERNAL' } }, { status: 500, statusText: 'x' });
      await settle();
      await settle();
      const reload = fixture.componentInstance.reload(true);
      http.expectOne(URL).flush([done], { headers });
      await settle();
      expectEarlier().flush({ items: [e1, e2], nextCursor: null });
      await reload;
      await settle();
      expect(past()).toEqual([1, 21, 22]);
      // 21 просто ще не показували — не підсвічується.
      expect(el.querySelector('.nri-flash')).toBeNull();
    });

    it('the list itself cannot be reread after finishing: the shown row gets the fresh state', async () => {
      await open(true, [{ ...e2, status: 'scheduled', doneAt: null }, done]);
      dialogOpen.mockReturnValueOnce({ afterClosed: () => of(e2) });
      row(22)!.querySelector<HTMLButtonElement>('button[data-action="finish"]')!.click();
      await settle();
      http.expectOne(URL).flush({ error: { code: 'INTERNAL' } }, { status: 500, statusText: 'x' });
      await settle();
      await settle();
      expect(buttons(22)).toEqual(['edit']);
    });

    it('a successful reload clears the error of «show earlier»; a failed refetch does not', async () => {
      await showFirstPage();
      button()!.click();
      await settle();
      expectEarlier().flush({ error: { code: 'INTERNAL' } }, { status: 500, statusText: 'x' });
      await settle();
      const alert = () => el.querySelector('.earlier [role="alert"]');
      const bad = fixture.componentInstance.reload();
      http.expectOne(URL).flush(all, { headers });
      await settle();
      expectEarlier().flush({ error: { code: 'INTERNAL' } }, { status: 500, statusText: 'x' });
      await bad;
      await settle();
      expect(alert()).not.toBeNull();
      const good = fixture.componentInstance.reload();
      http.expectOne(URL).flush(all, { headers });
      await settle();
      expectEarlier().flush({ items: [e1, e2], nextCursor: 'c1' });
      await good;
      await settle();
      expect(alert()).toBeNull();
    });

    it('earlier rows follow the same action rules; a summary edit updates the row', async () => {
      await showFirstPage(true);
      expect(buttons(21)).toEqual(['edit']);
      dialogOpen.mockReturnValueOnce({ afterClosed: () => of({ ...e1, summary: 'Дописано' }) });
      row(21)!.querySelector<HTMLButtonElement>('[data-summary-action="edit"]')!.click();
      await settle();
      expect(row(21)!.textContent).toContain('Дописано');
    });

    it('another game starts from its own list', async () => {
      await showFirstPage();
      fixture.componentRef.setInput('gameId', 4);
      await settle();
      expect(past()).toEqual([]);
      http.expectOne('/api/games/4/sessions').flush([done], { headers });
      await settle();
      expect(past()).toEqual([1]);
      // Інша гра — знову згорнутий список: «Показати раніші» лише після «Усі сесії».
      expect(button()).toBeNull();
      el.querySelector<HTMLButtonElement>('.show-all')!.click();
      await settle();
      expect(button()).not.toBeNull();
    });
  });

  it('splits upcoming and past, marks rescheduled, shows reasons and summaries', async () => {
    await create(false);
    const upcomingIds = [...el.querySelectorAll('.upcoming [data-session-id]')].map((n) =>
      n.getAttribute('data-session-id'),
    );
    const pastIds = [...el.querySelectorAll('.past [data-session-id]')].map((n) =>
      n.getAttribute('data-session-id'),
    );
    expect(upcomingIds).toEqual(['3', '4']);
    // Минулі — від найновішої.
    expect(pastIds).toEqual(['2', '1']);
    expect(row(3)!.querySelector('.rescheduled')).not.toBeNull();
    expect(row(4)!.textContent).toContain('Майстер у відпустці');
    expect(row(4)!.querySelector('.status')!.getAttribute('data-status')).toBe('cancelled');
    expect(row(1)!.textContent).toContain('Знайшли карту');
    expect(el.querySelector('button[data-action]')).toBeNull();
  });

  it('times are in the viewer zone, without a zone label', async () => {
    await create(false);
    const expected = formatDateTime(upcoming.startsAt, 'Europe/Warsaw');
    expect(row(3)!.querySelector('time')!.textContent!.trim()).toBe(expected);
    expect(expected).not.toMatch(/GMT|CET|EET/);
    expect(row(3)!.querySelector('time')!.getAttribute('datetime')).toBe(upcoming.startsAt);
  });

  it('the GM can finish only sessions that already started', async () => {
    await create(true);
    expect(buttons(2)).toEqual(['finish', 'extend', 'reschedule', 'cancel']);
    // Ранги: головна — залита, другорядні — обведені, небезпечна — текстова кольору небезпеки.
    const ranks = [...row(2)!.querySelectorAll<HTMLElement>('button[data-action]')].map((b) => [
      b.dataset['rank'],
      b.classList.contains('nri-danger'),
    ]);
    expect(ranks).toEqual([
      ['primary', false],
      ['secondary', false],
      ['secondary', false],
      ['danger', true],
    ]);
    expect(buttons(3)).toEqual(['alternatives', 'reschedule', 'cancel']);
    // Проведену — лише виправити (План 81).
    expect(buttons(1)).toEqual(['edit']);
    expect(buttons(4)).toEqual([]);
  });

  it('co-GM (План 70): reschedule and cancel, never finish; still answers RSVP', async () => {
    await create(false);
    fixture.componentRef.setInput('coGm', true);
    await settle();
    expect(buttons(3)).toEqual(['alternatives', 'reschedule', 'cancel']);
    // Сесія, що вже почалась, — справа майстра.
    expect(buttons(2)).toEqual([]);
    expect(row(3)!.querySelector('.rsvp')).not.toBeNull();
    fixture.componentRef.setInput('oneshot', true);
    await settle();
    expect(buttons(3)).toEqual(['alternatives', 'reschedule']);
  });

  it('«Продовжити» (План 80): лише майстер і точний час; підпис часу автозавершення', async () => {
    const auto: SessionDto = { ...started, autoFinishAt: '2026-11-20T20:30:00.000Z' };
    const approx: SessionDto = { ...started, id: 9, startWindowMinutes: 120 };
    await create(true, true, [done, auto, upcoming, approx]);
    expect(buttons(9)).not.toContain('extend');
    expect(row(2)!.querySelector('.auto-finish')!.textContent).toContain('sessions.autoFinishAt');
    expect(row(3)!.querySelector('.auto-finish')).toBeNull();
    expect(row(9)!.querySelector('.auto-finish')).toBeNull();

    const longer = { ...auto, durationMinutes: 240 };
    dialogOpen.mockReturnValueOnce({ afterClosed: () => of(longer) });
    row(2)!.querySelector<HTMLButtonElement>('button[data-action="extend"]')!.click();
    await settle();
    expect(dialogOpen).toHaveBeenCalledWith(
      ExtendSessionDialog,
      expect.objectContaining({ data: expect.objectContaining({ session: auto }) }),
    );
    http.expectOne('/api/games/3/sessions').flush([done, longer, upcoming, approx]);
    await settle();
    await settle();
    await vi.waitFor(() => expect(el.textContent).toContain('sessions.done.extend'));

    fixture.componentRef.setInput('coGm', true);
    fixture.componentRef.setInput('isGm', false);
    await settle();
    expect(buttons(2)).toEqual([]);
  });

  describe('«Підтримати» під списком (План 71)', () => {
    const recent: SessionDto = {
      ...done,
      id: 7,
      startsAt: new Date(Date.now() - 86_400_000).toISOString(),
      doneAt: new Date(Date.now() - 82_800_000).toISOString(),
    };
    beforeEach(() => localStorage.removeItem('nri.support.hiddenUntil'));
    const withUrl = () =>
      TestBed.overrideProvider(SUPPORT_PAGE_URL, { useValue: 'https://example.test/b' });

    it('shows after a session finished in the last days', async () => {
      withUrl();
      await create(false, true, [recent, upcoming]);
      expect(el.querySelector('nri-support-nudge .support-nudge')).not.toBeNull();
    });

    it('not for an old finished session, unless the whole game is finished', async () => {
      withUrl();
      await create(false, true, [done, upcoming]);
      expect(el.querySelector('nri-support-nudge')).toBeNull();
      fixture.componentRef.setInput('finished', true);
      await settle();
      expect(el.querySelector('nri-support-nudge .support-nudge')).not.toBeNull();
    });

    it('nothing while the Base link is not set', async () => {
      await create(false, true, [recent]);
      expect(el.querySelector('.support-nudge')).toBeNull();
    });
  });

  it('a finished or cancelled game: only the held sessions can be corrected', async () => {
    await create(true, false);
    expect([1, 2, 3, 4].map((id) => buttons(id))).toEqual([['edit'], [], [], []]);
    // Незавершена минула сесія вже не «очікує завершення».
    expect(row(2)!.querySelector('.status')!.textContent).toContain('sessions.status.unfinished');
  });

  it('paused campaign: the GM can only finish sessions that already started (CODE-04)', async () => {
    const approxStarted: SessionDto = { ...started, id: 9, startWindowMinutes: 120 };
    await create(true, false, [...all, approxStarted], false, true);
    expect(buttons(2)).toEqual(['finish']);
    expect(row(2)!.querySelector('.status')!.textContent).toContain('sessions.status.awaiting');
    // Майбутня й скасована — без дій; з приблизним часом — спершу уточнити.
    expect([3, 4].map((id) => buttons(id))).toEqual([[], []]);
    expect(buttons(9)).toEqual(['pin', 'finish']);
    expect(row(9)!.querySelector('.status')!.textContent).toContain('sessions.status.awaiting');
    // Підсумок проведеної — як завжди.
    expect(row(1)!.querySelector('[data-summary-action="edit"]')).not.toBeNull();

    dialogOpen.mockReturnValueOnce({ afterClosed: () => of({ ...started, status: 'done' }) });
    row(2)!.querySelector<HTMLButtonElement>('button[data-action="finish"]')!.click();
    await settle();
    expect(dialogOpen).toHaveBeenCalledWith(FinishSessionDialog, expect.anything());
    http.expectOne('/api/games/3/sessions').flush([done, { ...started, status: 'done' }]);
    await settle();
    expect(row(2)!.querySelector('.status')!.getAttribute('data-status')).toBe('done');
  });

  it('paused campaign: «pin time» offers only past starts', async () => {
    const approxStarted: SessionDto = { ...started, id: 9, startWindowMinutes: 120 };
    await create(true, false, [approxStarted], false, true);
    dialogOpen.mockReturnValueOnce({
      afterClosed: () => of({ ...approxStarted, startWindowMinutes: null }),
    });
    row(9)!.querySelector<HTMLButtonElement>('button[data-action="pin"]')!.click();
    await vi.waitFor(() => expect(dialogOpen).toHaveBeenCalled());
    expect(dialogOpen).toHaveBeenCalledWith(
      PinTimeDialog,
      expect.objectContaining({
        data: { sessionId: 9, viewerTimezone: 'Europe/Warsaw', pastOnly: true },
      }),
    );
    await settle();
    http.expectOne('/api/games/3/sessions').flush([{ ...approxStarted, startWindowMinutes: null }]);
    await settle();
    await settle();
    expect(buttons(9)).toEqual(['finish']);
  });

  it('paused campaign: a member gets no session actions', async () => {
    const approxStarted: SessionDto = { ...started, id: 9, startWindowMinutes: 120 };
    await create(false, false, [...all, approxStarted], false, true);
    expect(el.querySelector('button[data-action]')).toBeNull();
  });

  it('a started session of a running game awaits finishing', async () => {
    await create(false);
    expect(row(2)!.querySelector('.status')!.textContent).toContain('sessions.status.awaiting');
  });

  it('system cancel reasons are translated, GM reasons shown as typed', async () => {
    await create(false);
    const reload = fixture.componentInstance.reload();
    http
      .expectOne('/api/games/3/sessions')
      .flush([
        { ...cancelled, id: 5, cancelReason: 'rule_changed' },
        { ...cancelled, id: 6, cancelReason: 'game_finished' },
        cancelled,
      ]);
    await reload;
    await settle();
    expect(row(5)!.querySelector('.reason')!.textContent).toContain(
      'sessions.systemReason.rule_changed',
    );
    expect(row(6)!.querySelector('.reason')!.textContent).toContain(
      'sessions.systemReason.game_finished',
    );
    expect(row(4)!.querySelector('.reason')!.textContent).toContain('Майстер у відпустці');
  });

  it('finish opens the dialog; afterwards the list reloads and the row gets focus', async () => {
    await create(true);
    dialogOpen.mockReturnValueOnce({
      afterClosed: () => of({ ...started, status: 'done' }),
    });
    row(2)!.querySelector<HTMLButtonElement>('button[data-action="finish"]')!.click();
    await settle();
    expect(dialogOpen).toHaveBeenCalledWith(
      FinishSessionDialog,
      expect.objectContaining({ data: expect.objectContaining({ sessionId: 2, gameId: 3 }) }),
    );
    http.expectOne('/api/games/3/sessions').flush([done, { ...started, status: 'done' }]);
    await settle();
    await settle();
    expect(row(2)!.querySelector('.status')!.getAttribute('data-status')).toBe('done');
    expect(el.textContent).toContain('sessions.done.finish');
    expect(changed).toHaveBeenCalled();
    expect(document.activeElement).toBe(row(2));
  });

  it('reschedule and cancel pass the game zone; a dismissed dialog changes nothing', async () => {
    await create(true);
    dialogOpen.mockReturnValueOnce({ afterClosed: () => of(undefined) });
    row(3)!.querySelector<HTMLButtonElement>('button[data-action="reschedule"]')!.click();
    await settle();
    expect(dialogOpen).toHaveBeenCalledWith(
      RescheduleDialog,
      expect.objectContaining({
        data: expect.objectContaining({ timezone: 'Europe/Kyiv', viewerTimezone: 'Europe/Warsaw' }),
      }),
    );
    http.expectNone('/api/games/3/sessions');
    expect(changed).not.toHaveBeenCalled();

    dialogOpen.mockReturnValueOnce({ afterClosed: () => of({ ...upcoming, status: 'cancelled' }) });
    row(3)!.querySelector<HTMLButtonElement>('button[data-action="cancel"]')!.click();
    await settle();
    expect(dialogOpen).toHaveBeenLastCalledWith(CancelSessionDialog, expect.anything());
    http.expectOne('/api/games/3/sessions').flush(all);
    await settle();
    await settle();
    expect(el.textContent).toContain('sessions.done.cancel');
  });
  describe('oneshot', () => {
    const cancelledOne: SessionDto = {
      ...upcoming,
      id: 31,
      status: 'cancelled',
      cancelReason: 'game_cancelled',
    };

    it('«Скасувати гру» replaces «Скасувати сесію» and asks the page, not the session dialog', async () => {
      await create(true, true, all, false, false, {}, true);
      expect(buttons(2)).toEqual(['finish', 'extend', 'reschedule', 'cancelGame']);
      expect(buttons(3)).toEqual(['alternatives', 'reschedule', 'cancelGame']);
      const asked = vi.fn();
      fixture.componentInstance.cancelGame.subscribe(asked);
      row(3)!.querySelector<HTMLButtonElement>('button[data-action="cancelGame"]')!.click();
      await settle();
      expect(asked).toHaveBeenCalledTimes(1);
      expect(dialogOpen).not.toHaveBeenCalled();
      http.expectNone('/api/games/3/sessions');
    });

    it('a cancelled session of a running game offers «Перенести» and «Скасувати гру» to the GM', async () => {
      await create(true, true, [cancelledOne], false, false, {}, true);
      expect(buttons(31)).toEqual(['reschedule', 'cancelGame']);
    });

    it('a cancelled session next to a scheduled or a done one offers nothing', async () => {
      await create(true, true, [cancelledOne, upcoming], false, false, {}, true);
      expect(buttons(31)).toEqual([]);
      expect(buttons(upcoming.id)).toEqual(['alternatives', 'reschedule', 'cancelGame']);
      TestBed.resetTestingModule();
      await create(
        true,
        true,
        [cancelledOne, { ...upcoming, id: 32, status: 'done' }],
        false,
        false,
        {},
        true,
      );
      expect(buttons(31)).toEqual([]);
      TestBed.resetTestingModule();
      await create(true, true, [cancelledOne, { ...cancelledOne, id: 33 }], false, false, {}, true);
      expect(buttons(31)).toEqual(['reschedule', 'cancelGame']);
    });

    it('a cancelled oneshot session offers nothing to non-GM or in a closed game; a campaign one neither', async () => {
      await create(false, true, [cancelledOne], false, false, {}, true);
      expect(buttons(31)).toEqual([]);
      TestBed.resetTestingModule();
      await create(true, false, [cancelledOne], false, false, {}, true);
      expect(buttons(31)).toEqual([]);
      TestBed.resetTestingModule();
      await create(true, true, [cancelledOne]);
      expect(buttons(31)).toEqual([]);
    });
  });

  describe('approximate start time', () => {
    const approxUpcoming: SessionDto = { ...upcoming, id: 8, startWindowMinutes: 180 };
    const approxStarted: SessionDto = { ...started, id: 9, startWindowMinutes: 120 };

    it('shows the window as a range with «time TBD»; exact sessions stay as they were', async () => {
      await create(false, true, [approxUpcoming, upcoming]);
      const time = row(8)!.querySelector('time')!.textContent!.trim();
      expect(time).toBe(formatWindow(approxUpcoming.startsAt, 180, 'Europe/Warsaw'));
      // 2 бер. 2027, 18:00–21:00 за Варшавою.
      expect(time).toContain('18:00–21:00');
      expect(row(8)!.querySelector('.approx')!.textContent).toContain(
        'sessions.window.approxBadge',
      );
      expect(row(3)!.querySelector('.approx')).toBeNull();
    });

    it('the GM gets «pin time» first on windowed sessions only', async () => {
      await create(true, true, [approxUpcoming, approxStarted, upcoming]);
      expect(buttons(8)).toEqual(['pin', 'alternatives', 'reschedule', 'cancel']);
      expect(buttons(9)).toEqual(['pin', 'reschedule', 'finish', 'cancel']);
      expect(buttons(3)).toEqual(['alternatives', 'reschedule', 'cancel']);
    });

    it('«pin time» opens the dialog; afterwards the list reloads', async () => {
      await create(true, true, [approxUpcoming]);
      dialogOpen.mockReturnValueOnce({
        afterClosed: () => of({ ...approxUpcoming, startWindowMinutes: null }),
      });
      row(8)!.querySelector<HTMLButtonElement>('button[data-action="pin"]')!.click();
      // Діалог вантажиться окремим чанком.
      await vi.waitFor(() => expect(dialogOpen).toHaveBeenCalled());
      expect(dialogOpen).toHaveBeenCalledWith(
        PinTimeDialog,
        expect.objectContaining({ data: { sessionId: 8, viewerTimezone: 'Europe/Warsaw' } }),
      );
      await settle();
      http
        .expectOne('/api/games/3/sessions')
        .flush([{ ...approxUpcoming, startWindowMinutes: null }]);
      await settle();
      await settle();
      expect(el.textContent).toContain('sessions.done.pin');
      expect(row(8)!.querySelector('.approx')).toBeNull();
    });

    it('finish refused for an approximate time leads straight to «pin time»', async () => {
      await create(true, true, [approxStarted]);
      dialogOpen.mockReturnValueOnce({ afterClosed: () => of(PIN_FIRST) }).mockReturnValueOnce({
        afterClosed: () => of({ ...approxStarted, startWindowMinutes: null }),
      });
      row(9)!.querySelector<HTMLButtonElement>('button[data-action="finish"]')!.click();
      await vi.waitFor(() => expect(dialogOpen).toHaveBeenCalledTimes(2));
      expect(dialogOpen.mock.calls[0]![0]).toBe(FinishSessionDialog);
      expect(dialogOpen.mock.calls[1]![0]).toBe(PinTimeDialog);
      await settle();
      http
        .expectOne('/api/games/3/sessions')
        .flush([{ ...approxStarted, startWindowMinutes: null }]);
      await settle();
      await settle();
      expect(el.textContent).toContain('sessions.done.pinThenFinish');
    });
  });

  describe('a live clock', () => {
    afterEach(() => vi.useRealTimers());

    it('moves a session to the past once it starts and lets the GM finish it', async () => {
      vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
      vi.setSystemTime(new Date('2027-03-02T16:59:30.000Z'));
      await create(true);
      expect(row(3)!.closest('.upcoming')).not.toBeNull();
      expect(buttons(3)).toEqual(['alternatives', 'reschedule', 'cancel']);

      vi.advanceTimersByTime(60_000);
      await settle();
      expect(row(3)!.closest('.past')).not.toBeNull();
      expect(row(3)!.querySelector('.status')!.textContent).toContain('sessions.status.awaiting');
      expect(buttons(3)).toEqual(['finish', 'extend', 'reschedule', 'cancel']);
    });

    it('stops the clock when destroyed', async () => {
      vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
      await create(false);
      expect(vi.getTimerCount()).toBe(1);
      fixture.destroy();
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  describe('session note', () => {
    const toggle = (id: number) => row(id)!.querySelector<HTMLButtonElement>('button.note-toggle')!;

    it('expands inline, loads the private note and collapses again', async () => {
      await create(false);
      expect(toggle(3).getAttribute('aria-expanded')).toBe('false');
      expect(row(3)!.querySelector('nri-note-editor')).toBeNull();

      toggle(3).click();
      await settle();
      expect(toggle(3).getAttribute('aria-expanded')).toBe('true');
      const panelId = toggle(3).getAttribute('aria-controls')!;
      expect(row(3)!.querySelector(`#${panelId} nri-note-editor`)).not.toBeNull();
      http
        .expectOne('/api/sessions/3/notes/private')
        .flush({ body: 'Взяти кості', version: 1, updatedAt: '2026-11-20T10:00:00.000Z' });
      await settle();
      expect(row(3)!.querySelector('textarea')!.value).toBe('Взяти кості');

      toggle(3).click();
      await settle();
      expect(row(3)!.querySelector('nri-note-editor')).toBeNull();
    });
  });

  describe('RSVP', () => {
    const option = (id: number, st: string) =>
      row(id)!.querySelector<HTMLButtonElement>(`button[data-rsvp="${st}"]`);

    it('a member answers future scheduled sessions only; optimistic with aria-pressed', async () => {
      await create(false);
      expect(option(3, 'going')).not.toBeNull();
      // Скасована, минула й та, що вже почалась, — без RSVP.
      expect(row(4)!.querySelector('.rsvp')).toBeNull();
      expect(row(2)!.querySelector('.rsvp')).toBeNull();
      expect(row(1)!.querySelector('.rsvp')).toBeNull();
      expect(option(3, 'going')!.getAttribute('aria-pressed')).toBe('false');

      const mutated = vi.fn();
      fixture.componentInstance.mutated.subscribe(mutated);
      option(3, 'going')!.click();
      await settle();
      expect(mutated).toHaveBeenCalledTimes(1);
      // Вибір показано ще до відповіді сервера.
      expect(option(3, 'going')!.getAttribute('aria-pressed')).toBe('true');
      const req = http.expectOne('/api/sessions/3/rsvp');
      expect(req.request.method).toBe('PUT');
      expect(req.request.body).toEqual({ status: 'going' });
      req.flush({ ...upcoming, myRsvp: 'going' });
      await settle();
      // Ще раз після успіху — щоб тиша накрила й пізній власний пінг.
      expect(mutated).toHaveBeenCalledTimes(2);
      expect(option(3, 'going')!.getAttribute('aria-pressed')).toBe('true');
      expect(option(3, 'not_going')!.getAttribute('aria-pressed')).toBe('false');
      expect(el.querySelector('.message-area')!.textContent).toContain('sessions.rsvp.saved.going');
    });

    it('rolls back and shows the translated error on failure', async () => {
      await create(false, true, [{ ...upcoming, myRsvp: 'going' }]);
      option(3, 'not_going')!.click();
      await settle();
      expect(option(3, 'not_going')!.getAttribute('aria-pressed')).toBe('true');
      http
        .expectOne('/api/sessions/3/rsvp')
        .flush(
          { error: { code: 'SESSION_INVALID_STATE', message: 'x' } },
          { status: 409, statusText: 'Conflict' },
        );
      await settle();
      expect(option(3, 'going')!.getAttribute('aria-pressed')).toBe('true');
      expect(option(3, 'not_going')!.getAttribute('aria-pressed')).toBe('false');
      expect(el.querySelector('.message-area [role="alert"]')!.textContent).toContain(
        'errors.SESSION_INVALID_STATE',
      );
    });

    it('the GM gets no RSVP buttons but a summary with an expandable member list', async () => {
      const summary = {
        going: 1,
        notGoing: 1,
        members: [
          { publicId: 'aaaaaaaaaa', nickname: 'Сем', status: 'going' as const },
          { publicId: 'bbbbbbbbbb', nickname: 'Піпін', status: 'not_going' as const },
          { publicId: 'cccccccccc', nickname: 'Мері', status: null },
        ],
      };
      await create(true, true, [{ ...upcoming, rsvpSummary: summary }]);
      expect(row(3)!.querySelector('.rsvp')).toBeNull();
      const toggle = row(3)!.querySelector<HTMLButtonElement>('.summary-toggle')!;
      expect(toggle.textContent).toContain('sessions.rsvp.summary');
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
      const list = row(3)!.querySelector<HTMLElement>('.rsvp-list')!;
      expect(list.hidden).toBe(true);
      toggle.click();
      await settle();
      expect(toggle.getAttribute('aria-expanded')).toBe('true');
      expect(list.hidden).toBe(false);
      const states = [...list.querySelectorAll('li')].map((li) => li.getAttribute('data-rsvp'));
      expect(states).toEqual(['going', 'not_going', 'none']);
      expect(list.textContent).toContain('Мері');
    });
  });

  describe('badges', () => {
    it('a member sees «new»/«updated» and the sessions are marked viewed', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      try {
        await create(false, true, [
          { ...upcoming, seen: 'new' },
          { ...cancelled, seen: 'updated' },
          { ...done, seen: 'seen' },
        ]);
        expect(row(3)!.querySelector('.nri-seen-badge')!.getAttribute('data-seen')).toBe('new');
        expect(row(4)!.querySelector('.nri-seen-badge')!.getAttribute('data-seen')).toBe('updated');
        expect(row(1)!.querySelector('.nri-seen-badge')).toBeNull();
        vi.runOnlyPendingTimers();
        const req = http.expectOne('/api/me/views');
        expect(req.request.body).toEqual({ entityType: 'session', ids: [3, 4] });
        req.flush(null);
      } finally {
        vi.useRealTimers();
      }
    });

    it('the GM sees no session badges and marks nothing', async () => {
      await create(true, true, [{ ...upcoming, seen: 'new' }]);
      expect(el.querySelector('.nri-seen-badge')).toBeNull();
      await new Promise((r) => setTimeout(r, 1600));
      http.expectNone('/api/me/views');
    });

    it('reload(true) highlights sessions that changed', async () => {
      await create(false, true, [upcoming, cancelled]);
      const p = fixture.componentInstance.reload(true);
      http
        .expectOne('/api/games/3/sessions')
        .flush([{ ...upcoming, durationMinutes: 240 }, cancelled]);
      await p;
      await settle();
      expect(row(3)!.classList).toContain('nri-flash');
      expect(row(4)!.classList).not.toContain('nri-flash');
    });
  });

  describe('summary', () => {
    const LONG = 'Довгий підсумок пригоди. '.repeat(20);
    const long: SessionDto = { ...done, id: 9, summary: LONG };
    const summaryButtons = (id: number) =>
      [...row(id)!.querySelectorAll<HTMLButtonElement>('button[data-summary-action]')].map(
        (b) => b.dataset['summaryAction'],
      );

    it('a long summary is clamped to 3 lines with «show in full»; a short one is not', async () => {
      await create(false, true, [done, long]);
      const text = row(9)!.querySelector<HTMLElement>('.summary-text')!;
      expect(text.classList).toContain('clamped');
      const toggle = row(9)!.querySelector<HTMLButtonElement>('.summary-more')!;
      expect(toggle.textContent).toContain('sessions.summaryMore');
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
      expect(toggle.getAttribute('aria-controls')).toBe(text.id);
      toggle.click();
      await settle();
      expect(text.classList).not.toContain('clamped');
      expect(toggle.getAttribute('aria-expanded')).toBe('true');
      expect(toggle.textContent).toContain('sessions.summaryLess');
      expect(row(1)!.querySelector('.summary-more')).toBeNull();
      expect(row(1)!.querySelector('.summary-text')!.classList).not.toContain('clamped');
    });

    it('members get no summary buttons', async () => {
      await create(false, true, [done]);
      expect(summaryButtons(1)).toEqual([]);
    });

    it('the GM edits and sends; a sent summary shows the date instead of the button', async () => {
      await create(true, true, [done, { ...done, id: 5, summary: null }]);
      expect(summaryButtons(1)).toEqual(['edit', 'send']);
      // Без підсумку — лише «Додати підсумок».
      expect(summaryButtons(5)).toEqual(['edit']);
      expect(row(5)!.querySelector('[data-summary-action="edit"]')!.textContent).toContain(
        'sessions.summaryActions.add',
      );

      const edited = { ...done, summary: 'Знайшли дві карти' };
      dialogOpen.mockReturnValueOnce({ afterClosed: () => of(edited) });
      row(1)!.querySelector<HTMLButtonElement>('[data-summary-action="edit"]')!.click();
      await settle();
      expect(dialogOpen).toHaveBeenCalledWith(
        SessionSummaryDialog,
        expect.objectContaining({
          data: expect.objectContaining({ sessionId: 1, summary: 'Знайшли карту', sent: false }),
        }),
      );
      expect(row(1)!.textContent).toContain('Знайшли дві карти');
      expect(el.textContent).toContain('sessions.done.summary');

      dialogOpen.mockReturnValueOnce({ afterClosed: () => of(false) });
      row(1)!.querySelector<HTMLButtonElement>('[data-summary-action="send"]')!.click();
      await settle();
      expect(dialogOpen.mock.calls.at(-1)![0]).toBe(ConfirmDialog);
      http.expectNone('/api/sessions/1/summary/send');
      // Кнопки зайняті на час підтвердження; після «Скасувати» — знову доступні.
      await settle();
      expect(
        row(1)!.querySelector<HTMLButtonElement>('[data-summary-action="send"]')!.disabled,
      ).toBe(false);

      dialogOpen.mockReturnValueOnce({ afterClosed: () => of(true) });
      row(1)!.querySelector<HTMLButtonElement>('[data-summary-action="send"]')!.click();
      await settle();
      const sentAt = '2026-11-02T10:00:00.000Z';
      const req = http.expectOne('/api/sessions/1/summary/send');
      expect(req.request.method).toBe('POST');
      req.flush({ ...edited, summarySentAt: sentAt });
      await settle();
      expect(summaryButtons(1)).toEqual(['edit']);
      expect(row(1)!.querySelector('.summary-sent')!.textContent).toContain('sessions.summarySent');
      expect(el.textContent).toContain('sessions.done.summarySent');
    });

    it('a fast double click on «send» opens one confirmation and sends once', async () => {
      await create(true, true, [done]);
      const confirmed = new Subject<boolean>();
      dialogOpen.mockReturnValue({ afterClosed: () => confirmed });
      const send = row(1)!.querySelector<HTMLButtonElement>('[data-summary-action="send"]')!;
      send.click();
      send.click();
      await settle();
      expect(dialogOpen.mock.calls.filter(([c]) => c === ConfirmDialog)).toHaveLength(1);
      confirmed.next(true);
      confirmed.complete();
      await settle();
      http
        .expectOne('/api/sessions/1/summary/send')
        .flush({ ...done, summarySentAt: '2026-11-02T10:00:00.000Z' });
      await settle();
      expect(summaryButtons(1)).toEqual(['edit']);
    });

    it('a failed send shows the translated error and keeps the button', async () => {
      await create(true, true, [done]);
      dialogOpen.mockReturnValueOnce({ afterClosed: () => of(true) });
      row(1)!.querySelector<HTMLButtonElement>('[data-summary-action="send"]')!.click();
      await settle();
      http
        .expectOne('/api/sessions/1/summary/send')
        .flush(
          { error: { code: 'SUMMARY_ALREADY_SENT', message: 'x' } },
          { status: 409, statusText: 'Conflict' },
        );
      await settle();
      expect(el.textContent).toContain('errors.SUMMARY_ALREADY_SENT');
      expect(summaryButtons(1)).toEqual(['edit', 'send']);
    });

    it('a sent summary: no send button, «sent on» label', async () => {
      await create(true, true, [{ ...done, summarySentAt: '2026-11-02T10:00:00.000Z' }]);
      expect(summaryButtons(1)).toEqual(['edit']);
      expect(row(1)!.querySelector('.summary-sent')).not.toBeNull();
    });
  });

  describe('X-Card', () => {
    const MIN = 60_000;
    const at = (offsetMin: number): string =>
      new Date(Math.floor(Date.now() / MIN) * MIN + offsetMin * MIN).toISOString();
    // Почалась 10 хв тому; тривалість 3 год.
    const live: SessionDto = { ...base, id: 7, startsAt: at(-10), xCard: true };
    const xButton = (id = 7) =>
      el.querySelector<HTMLButtonElement>(`[data-session-id="${id}"] button.x-card`);

    // `disabledInteractive`: неактивна кнопка лишається у фокусі (aria-disabled, не disabled).
    it('member, x_card on, inside the window → small button with a tooltip hint', async () => {
      await create(false, true, [live]);
      const b = xButton();
      expect(b).not.toBeNull();
      expect(b!.textContent).toContain('sessions.xCard.label');
      expect(b!.getAttribute('aria-label')).toContain('sessions.xCard.aria');
      expect(b!.getAttribute('aria-disabled')).not.toBe('true');
    });

    it('no button: GM, x_card off, cancelled, too early or long after the end', async () => {
      await create(true, true, [live]);
      expect(xButton()).toBeNull();
      TestBed.resetTestingModule();
      await create(false, true, [
        { ...live, id: 8, xCard: false },
        { ...live, id: 9, status: 'cancelled' },
        { ...live, id: 10, startsAt: at(31) },
        // Кінець: −10 хв + 3 год → +170 хв; +30 хв запасу → недоступно з −10 −180 −31.
        { ...live, id: 11, startsAt: at(-180 - 31) },
        // На межі: за 29 хв до початку й 29 хв після кінця — ще можна.
        { ...live, id: 12, startsAt: at(29) },
        { ...live, id: 13, startsAt: at(-180 - 29) },
      ]);
      expect([8, 9, 10, 11].map((id) => xButton(id))).toEqual([null, null, null, null]);
      expect(xButton(12)).not.toBeNull();
      expect(xButton(13)).not.toBeNull();
    });

    it('one click, no confirm → POST; then «sent anonymously» and disabled until the limit ends', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'Date'] });
      try {
        await create(false, true, [live]);
        xButton()!.click();
        await settle();
        const req = http.expectOne('/api/sessions/7/x-card');
        expect(req.request.method).toBe('POST');
        expect(dialogOpen).not.toHaveBeenCalled();
        req.flush(null, { status: 204, statusText: 'No Content' });
        await settle();
        expect(xButton()!.getAttribute('aria-disabled')).toBe('true');
        expect(el.querySelector('.x-card-sent')!.textContent).toContain('sessions.xCard.sent');
        // Ще одне натискання в межах ліміту нічого не надсилає.
        xButton()!.click();
        await settle();
        http.expectNone('/api/sessions/7/x-card');
        vi.advanceTimersByTime(5 * MIN + 100);
        await settle();
        expect(xButton()!.getAttribute('aria-disabled')).not.toBe('true');
        expect(el.querySelector('.x-card-sent')!.textContent!.trim()).toBe('');
      } finally {
        vi.useRealTimers();
      }
    });

    it('429 (already sent from elsewhere) → the same «sent» state; other errors are shown', async () => {
      await create(false, true, [live, { ...live, id: 14 }]);
      xButton()!.click();
      await settle();
      http
        .expectOne('/api/sessions/7/x-card')
        .flush(
          { error: { code: 'RATE_LIMITED', details: { retryAfterSec: 120 } } },
          { status: 429, statusText: 'Too Many Requests' },
        );
      await settle();
      expect(xButton()!.getAttribute('aria-disabled')).toBe('true');
      expect(xButton()!.closest('li')!.querySelector('.x-card-sent')!.textContent).toContain(
        'sessions.xCard.sent',
      );
      xButton(14)!.click();
      await settle();
      http
        .expectOne('/api/sessions/14/x-card')
        .flush({ error: { code: 'X_CARD_NOT_NOW' } }, { status: 409, statusText: 'Conflict' });
      await settle();
      expect(el.textContent).toContain('errors.X_CARD_NOT_NOW');
      expect(xButton(14)!.getAttribute('aria-disabled')).not.toBe('true');
    });
  });

  describe('історія без прив’язок (Плани 80–81)', () => {
    const auto: SessionDto = { ...done, id: 9, autoDone: true };
    const action = (id: string) => el.querySelector<HTMLButtonElement>(`[data-action="${id}"]`);
    const click = async (id: string) => {
      action(id)!.click();
      await settle();
    };
    const closes = (value: unknown) => ({ afterClosed: () => of(value) });

    it('automation: a note, «confirm» and «not held»; own sessions — only «edit»', async () => {
      await create(true, true, [auto, { ...done, id: 8 }]);
      expect(el.querySelector('.auto-done')!.textContent).toContain('sessions.notHeld.auto');
      const ids = (id: number) =>
        [...el.querySelectorAll<HTMLElement>(`[data-session-id="${id}"] [data-action]`)].map(
          (b) => b.dataset['action'],
        );
      expect(ids(9)).toEqual(['confirmAuto', 'notHeld']);
      expect(ids(8)).toEqual(['edit']);
    });

    it('players see no actions', async () => {
      await create(false, true, [auto]);
      expect(action('confirmAuto')).toBeNull();
      expect(action('edit')).toBeNull();
      expect(el.querySelector('.auto-done')).toBeNull();
    });

    it('not held: confirm → request, the list reloads', async () => {
      await create(true, true, [auto]);
      dialogOpen.mockReturnValue(closes(true));
      await click('notHeld');
      const off: SessionDto = { ...done, id: 9, status: 'cancelled', cancelReason: 'not_held' };
      http.expectOne((r) => r.method === 'POST' && r.url === '/api/sessions/9/not-held').flush(off);
      await settle();
      http.expectOne('/api/games/3/sessions').flush([off]);
      await settle();
      await settle();
      expect(action('notHeld')).toBeNull();
      expect(el.textContent).toContain('sessions.systemReason.not_held');
      expect(el.textContent).toContain('sessions.done.notHeld');
      expect(changed).toHaveBeenCalled();
    });

    it('declined — nothing is sent; rated by a player — the reason', async () => {
      await create(true, true, [auto]);
      dialogOpen.mockReturnValue(closes(false));
      await click('notHeld');
      http.expectNone('/api/sessions/9/not-held');
      await settle();
      dialogOpen.mockReturnValue(closes(true));
      await click('notHeld');
      http
        .expectOne('/api/sessions/9/not-held')
        .flush({ error: { code: 'SESSION_RATED' } }, { status: 409, statusText: 'C' });
      await settle();
      expect(el.textContent).toContain('errors.SESSION_RATED');
    });

    it('edit: the record dialog; «remove» from it deletes a past session added by hand', async () => {
      const past: SessionDto = { ...done, id: 8, historyOnly: true };
      await create(true, true, [past]);
      expect(el.querySelector('.history-only')).not.toBeNull();
      dialogOpen.mockReturnValueOnce(closes('not-held')).mockReturnValueOnce(closes(true));
      await click('edit');
      await settle();
      expect(dialogOpen.mock.calls[0]![1].data).toMatchObject({ gameId: 3, session: past });
      expect(dialogOpen.mock.calls[1]![1].data.title).toBe('sessions.notHeld.removeTitle');
      http.expectOne('/api/sessions/8/not-held').flush(null);
      await settle();
      http.expectOne('/api/games/3/sessions').flush([]);
      await settle();
      await settle();
      expect(el.textContent).toContain('sessions.done.removed');
    });

    it('add a past session: only where the page allows it', async () => {
      await create(true, true, [upcoming]);
      const button = () => el.querySelector<HTMLButtonElement>('.add-past');
      expect(button()).toBeNull();
      fixture.componentRef.setInput('pastAddable', true);
      await settle();
      const past: SessionDto = { ...done, id: 8, historyOnly: true };
      dialogOpen.mockReturnValueOnce(closes(past));
      button()!.click();
      await settle();
      expect(dialogOpen.mock.calls[0]![1].data).toMatchObject({ gameId: 3, session: null });
      http.expectOne('/api/games/3/sessions').flush([past, upcoming]);
      await settle();
      await settle();
      expect(el.querySelector('[data-session-id="8"]')).not.toBeNull();
      expect(el.textContent).toContain('sessions.done.past');
    });

    it('add a session: the GM and the co-GM of a running campaign; hints from the last session', async () => {
      await create(true, true, [upcoming]);
      const button = () => el.querySelector<HTMLButtonElement>('.add-new');
      const added: SessionDto = { ...base, id: 9, startsAt: '2027-03-05T17:00:00.000Z' };
      dialogOpen.mockReturnValueOnce(closes(added));
      button()!.click();
      await settle();
      expect(dialogOpen.mock.calls[0]![1].data).toEqual({
        session: null,
        gameId: 3,
        durationMinutes: upcoming.durationMinutes,
        time: '19:00',
        timezone: 'Europe/Kyiv',
        viewerTimezone: expect.any(String),
        beforeRequest: expect.any(Function),
      });
      http.expectOne('/api/games/3/sessions').flush([upcoming, added]);
      await settle();
      await settle();
      expect(el.querySelector('[data-session-id="9"]')).not.toBeNull();
      expect(el.textContent).toContain('sessions.done.add');
      expect(changed).toHaveBeenCalled();
      // Ваншот і гра не в наборі й не йде — без кнопки.
      fixture.componentRef.setInput('oneshot', true);
      await settle();
      expect(button()).toBeNull();
      fixture.componentRef.setInput('oneshot', false);
      fixture.componentRef.setInput('manageable', false);
      await settle();
      expect(button()).toBeNull();
      // Гравець не бачить, співмайстер бачить.
      fixture.componentRef.setInput('manageable', true);
      fixture.componentRef.setInput('isGm', false);
      await settle();
      expect(button()).toBeNull();
      fixture.componentRef.setInput('coGm', true);
      await settle();
      expect(button()).not.toBeNull();
    });

    it('a past session added by hand cannot be rated', async () => {
      await create(false, true, [{ ...done, historyOnly: true, doneAt: null }], true);
      expect(el.querySelector('.rate-link')).toBeNull();
    });
  });
});
