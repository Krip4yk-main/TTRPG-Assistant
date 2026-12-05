import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { provideTranslateService, TranslateService } from '@ngx-translate/core';
import { LiveAnnouncer } from '@angular/cdk/a11y';
import { MatDialog } from '@angular/material/dialog';
import { Subject, of } from 'rxjs';
import type { AvailabilityDto, GameBusyDto, ImportBusyDto, MeDto } from '@nri/shared';
import { AvailabilityEditor, SCROLL_CENTER_HOUR, centerOnHour } from './availability-editor';
import {
  cellsToSlots,
  gameBusyCells,
  slotsToCells,
  withTemplate,
  WORKDAYS,
} from './availability-grid';
import { AuthStore } from '../../../core/auth/auth.store';
import { browserZone } from '../../../core/i18n/dates';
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

const empty: AvailabilityDto = { timezone: 'Europe/Kyiv', slots: [], busyDates: [] };

describe('availability-grid', () => {
  it('converts slots to cells and back, merging adjacent cells', () => {
    const slots = [
      { weekday: 1 as const, startMin: 1140, endMin: 1380 },
      { weekday: 6 as const, startMin: 0, endMin: 1440 },
    ];
    const cells = slotsToCells(slots);
    expect(cells.filter(Boolean)).toHaveLength(8 + 48);
    expect(cellsToSlots(cells, 'free')).toEqual(slots);
    expect(cellsToSlots(cells, 'busy')).toEqual([]);
  });

  it('keeps free and busy apart; touching marks of different kinds do not merge', () => {
    const free = [{ weekday: 1 as const, startMin: 1080, endMin: 1200 }];
    const busy = [
      { weekday: 1 as const, startMin: 540, endMin: 1080 },
      { weekday: 1 as const, startMin: 1200, endMin: 1440 },
    ];
    const cells = slotsToCells(free, busy);
    expect(cellsToSlots(cells, 'free')).toEqual(free);
    expect(cellsToSlots(cells, 'busy')).toEqual(busy);
  });

  it('a busy template keeps free time, a free one covers busy time', () => {
    const free = [{ weekday: 0 as const, startMin: 600, endMin: 660 }];
    const work = withTemplate(slotsToCells(free), WORKDAYS, 'busy');
    expect(cellsToSlots(work, 'free')).toEqual(free);
    expect(cellsToSlots(work, 'busy').slice(0, 2)).toEqual([
      { weekday: 0, startMin: 540, endMin: 600 },
      { weekday: 0, startMin: 660, endMin: 1080 },
    ]);
    const back = withTemplate(work, WORKDAYS);
    expect(cellsToSlots(back, 'busy')).toEqual([]);
  });
});

describe('gameBusyCells', () => {
  const busy = (start: string, end: string) => ({
    gameId: 1,
    gameTitle: 'Гра',
    sessionId: 1,
    start,
    end,
  });
  const busyIndexes = (cells: unknown[][]) => cells.flatMap((c, i) => (c.length ? [i] : []));

  // «Зараз» — глобальний TEST_NOW (пн 23.11.2026, src/testing/test-now.ts), до дат фікстур;
  // реальний годинник перевіряє src/testing/clock.spec.ts.
  it('uses the zoned minute of day (Asia/Kathmandu, UTC+5:45)', () => {
    // Пт 27.11 19:00–20:00 за Катманду = 13:15–14:15 UTC.
    const cells = gameBusyCells(
      [busy('2026-11-27T13:15:00.000Z', '2026-11-27T14:15:00.000Z')],
      'Asia/Kathmandu',
    );
    expect(busyIndexes(cells)).toEqual([4 * 48 + 38, 4 * 48 + 39]);
  });

  it('marks a partially covered cell and stops at the end', () => {
    // 19:10–19:40 за Києвом → клітинки 19:00 і 19:30.
    const cells = gameBusyCells(
      [busy('2026-11-27T17:10:00.000Z', '2026-11-27T17:40:00.000Z')],
      'Europe/Kyiv',
    );
    expect(busyIndexes(cells)).toEqual([4 * 48 + 38, 4 * 48 + 39]);
  });
});

describe('gameBusyCells — long and all-day intervals', () => {
  const tz = 'Europe/Kyiv';
  const at = (start: string, end: string) => [{ gameTitle: 'К', start, end }];
  const days = (cells: string[][]) => [
    ...new Set(cells.flatMap((c, i) => (c.length ? [Math.floor(i / 48)] : []))),
  ];

  it('an all-day event reads 00:00–24:00 and fills exactly its day', () => {
    // Пт 27.11 за Києвом.
    const cells = gameBusyCells(at('2026-11-26T22:00:00.000Z', '2026-11-27T22:00:00.000Z'), tz);
    expect(days(cells)).toEqual([4]);
    expect(cells.filter((c) => c.length)).toHaveLength(48);
    expect(cells[4 * 48]).toEqual(['К, 27.11, 00:00–24:00']);
  });

  it('a night event keeps one date, a longer one shows both', () => {
    const night = gameBusyCells(at('2026-11-27T20:00:00.000Z', '2026-11-28T00:00:00.000Z'), tz);
    expect(night[4 * 48 + 44]).toEqual(['К, 27.11, 22:00–02:00']);
    const long = gameBusyCells(at('2026-11-26T22:00:00.000Z', '2026-11-29T10:00:00.000Z'), tz);
    expect(long[4 * 48]).toEqual(['К, 27.11 00:00 – 29.11 12:00']);
  });

  it('is clipped to the window: last week is not painted over this one', () => {
    const window = {
      from: new Date('2026-11-22T22:00:00.000Z'), // пн 23.11
      to: new Date('2026-11-29T22:00:00.000Z'),
    };
    const busy = at('2026-11-10T22:00:00.000Z', '2026-11-24T22:00:00.000Z');
    expect(days(gameBusyCells(busy, tz, Date.now(), window))).toEqual([0, 1]);
  });
});

describe('AvailabilityEditor', () => {
  let fixture: ComponentFixture<AvailabilityEditor>;
  let http: HttpTestingController;
  let emitted: AvailabilityDto[];
  /** Відповідь діалогу підтвердження «Очистити». */
  let confirmResult = true;
  let dialogOpen: ReturnType<typeof vi.fn>;
  let announce: ReturnType<typeof vi.fn>;

  const el = () => fixture.nativeElement as HTMLElement;
  const cell = (day: number, index: number) =>
    el().querySelector<HTMLButtonElement>(`button.cell[data-day="${day}"][data-cell="${index}"]`)!;
  /** Позначка клітинки: `free`, `busy` або `null` (порожня). */
  const mark = (day: number, index: number) => cell(day, index).getAttribute('data-mark');
  /** Вмикає «Фарбувати», якщо ще не ввімкнено (`custom` — одразу ввімкнено). */
  const edit = async () => {
    if (!button('paint-toggle').classList.contains('active')) button('paint-toggle').click();
    await settle();
  };
  /** Дотик пальцем: pointerdown (touch) + клік. */
  const tap = (day: number, index: number) => {
    const target = cell(day, index);
    const down = new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 });
    Object.defineProperty(down, 'pointerType', { value: 'touch' });
    target.dispatchEvent(down);
    target.dispatchEvent(new MouseEvent('pointerup', { bubbles: true }));
    target.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0, detail: 1 }));
    return down;
  };
  const brush = async (b: string) => {
    el().querySelector<HTMLElement>(`.brush-${b} button`)!.click();
    await settle();
  };
  const settle = async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };
  const pointer = (type: string, target: EventTarget) =>
    target.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0 }));
  const key = (target: HTMLElement, k: string, shiftKey = false) =>
    target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, shiftKey }));
  const button = (cls: string) => el().querySelector<HTMLButtonElement>(`button.${cls}`)!;

  const gameBusyUrl = '/api/me/calendar/game-busy';
  const importBusyUrl = '/api/me/calendar/import-busy';
  /** Зайнятість від ігор запитується лише в режимі `save`, після завантаження календаря. */
  let busyParams: { from: string | null; to: string | null } | null = null;
  const flushGameBusy = (busy: GameBusyDto[] = [], imported: ImportBusyDto[] = []) => {
    http.expectOne((r) => r.method === 'GET' && r.url === importBusyUrl).flush(imported);
    const req = http.expectOne((r) => r.method === 'GET' && r.url === gameBusyUrl);
    busyParams = { from: req.request.params.get('from'), to: req.request.params.get('to') };
    req.flush(busy);
  };

  async function setup(
    mode: 'save' | 'custom',
    initial: AvailabilityDto | null = null,
    busy: GameBusyDto[] = [],
    imported: ImportBusyDto[] = [],
  ) {
    dialogOpen = vi.fn(() => ({ afterClosed: () => of(confirmResult) }));
    announce = vi.fn(() => Promise.resolve());
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        provideTranslateService(),
        { provide: MatDialog, useValue: { open: dialogOpen } },
        { provide: LiveAnnouncer, useValue: { announce } },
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
    TestBed.inject(AuthStore).setMe(me);
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(AvailabilityEditor);
    fixture.componentRef.setInput('mode', mode);
    fixture.componentRef.setInput('initial', initial);
    emitted = [];
    fixture.componentInstance.changed.subscribe((a) => emitted.push(a));
    await settle();
    if (!initial) {
      http.expectOne((r) => r.method === 'GET' && r.url === '/api/me/availability').flush(empty);
      await settle();
    }
    if (mode === 'save') {
      flushGameBusy(busy, imported);
      await settle();
    } else {
      http.expectNone(gameBusyUrl);
      http.expectNone(importBusyUrl);
    }
  }

  afterEach(() => {
    http.verify();
    vi.restoreAllMocks();
    confirmResult = true;
  });

  it('renders an accessible 7 x 48 grid with labelled cells', async () => {
    await setup('save');
    const grid = el().querySelector('[role=grid]')!;
    expect(grid).not.toBeNull();
    expect(el().querySelectorAll('[role=gridcell]')).toHaveLength(7 * 48);
    expect(el().querySelectorAll('[role=gridcell] > button.cell')).toHaveLength(7 * 48);
    expect(cell(1, 38).getAttribute('type')).toBe('button');
    // День + час (без перекладів ключі — це «games.weekdaysLong.1»).
    expect(cell(1, 38).getAttribute('aria-label')).toBe(
      'games.weekdaysLong.1, 19:00–19:30, calendar.cell.unknown',
    );
    expect(mark(1, 38)).toBeNull();
    // Рівно одна клітинка в порядку табуляції (roving tabindex).
    expect(el().querySelectorAll('button.cell[tabindex="0"]')).toHaveLength(1);
  });

  it('dragging from Tue 19:00 to Tue 23:00 saves the slot {1, 1140, 1380}', async () => {
    await setup('save');
    await edit();
    pointer('pointerdown', cell(1, 38));
    pointer('pointerenter', cell(1, 42));
    pointer('pointerenter', cell(1, 45)); // 22:30–23:00
    pointer('pointerup', document);
    await settle();
    expect(mark(1, 45)).toBe('free');
    expect(mark(1, 46)).toBeNull();

    button('save').click();
    await settle();
    const put = http.expectOne((r) => r.method === 'PUT' && r.url === '/api/me/availability');
    // Пояс — лише для читання (R5): PUT його не надсилає й пояс акаунта не змінює.
    expect(put.request.body).toEqual({
      slots: [{ weekday: 1, startMin: 1140, endMin: 1380 }],
      busySlots: [],
      busyDates: [],
      days: [],
    });
    const saved = { ...empty, slots: [{ weekday: 1 as const, startMin: 1140, endMin: 1380 }] };
    put.flush(saved);
    await settle();
    http.expectNone('/api/me');
    expect(emitted).toEqual([saved]);
  });

  it('the weekly total uses a decimal comma', async () => {
    await setup('save', { ...empty, slots: [{ weekday: 2, startMin: 600, endMin: 810 }] });
    const translate = TestBed.inject(TranslateService);
    translate.setTranslation('uk', { calendar: { selected: '{{hours}} / {{busy}} год' } });
    translate.use('uk');
    await settle();
    expect(el().querySelector('.count')!.textContent!.trim()).toBe('3,5 / 0 год');
  });

  it('dragging over selected cells clears them', async () => {
    await setup('save', {
      ...empty,
      slots: [{ weekday: 2, startMin: 600, endMin: 720 }],
    });
    await edit();
    pointer('pointerdown', cell(2, 20));
    pointer('pointerenter', cell(2, 21));
    pointer('pointerup', document);
    await settle();
    expect(mark(2, 20)).toBeNull();
    expect(mark(2, 22)).toBe('free');
  });

  it('keyboard: arrows move focus, space toggles, shift+arrow extends', async () => {
    await setup('custom', empty);
    const start = cell(1, 38);
    start.focus();
    key(start, ' ');
    await settle();
    expect(mark(1, 38)).toBe('free');

    key(cell(1, 38), 'ArrowDown');
    await settle();
    expect(document.activeElement).toBe(cell(1, 39));
    expect(cell(1, 39).getAttribute('tabindex')).toBe('0');
    key(cell(1, 39), ' ');
    await settle();

    key(cell(1, 39), 'ArrowDown', true);
    await settle();
    expect(document.activeElement).toBe(cell(1, 40));

    key(cell(1, 40), 'ArrowRight');
    await settle();
    expect(document.activeElement).toBe(cell(2, 40));
    expect(mark(2, 40)).toBeNull();

    button('apply').click();
    await settle();
    expect(emitted).toEqual([
      {
        timezone: 'Europe/Kyiv',
        slots: [{ weekday: 1, startMin: 1140, endMin: 1230 }],
        busySlots: [],
        busyDates: [],
      },
    ]);
    http.expectNone((r) => r.method === 'PUT');
  });

  it('custom mode never saves and shows no save button', async () => {
    await setup('custom', empty);
    expect(el().querySelector('button.save')).toBeNull();
    expect(button('apply')).toBeTruthy();
  });

  it('save mode does not mention the time zone (it lives in account settings only)', async () => {
    vi.spyOn(browserZone, 'get').mockReturnValue('Asia/Tokyo');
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
            on: () => new Subject(),
            sessionLost$: new Subject(),
          },
        },
      ],
    });
    TestBed.inject(AuthStore).setMe({ ...me, timezone: 'America/New_York' });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(AvailabilityEditor);
    fixture.componentRef.setInput('mode', 'save');
    await settle();
    http
      .expectOne((r) => r.method === 'GET' && r.url === '/api/me/availability')
      .flush({ ...empty, timezone: 'America/New_York' });
    await settle();
    flushGameBusy();
    await settle();
    // Пояс показано лише в налаштуваннях акаунта — у календарі жодних згадок.
    expect(el().querySelector('.tz')).toBeNull();
    expect(el().textContent).not.toContain('America/New_York');
    expect(el().querySelector('.use-browser-tz')).toBeNull();
    expect(el().textContent).not.toContain('calendar.useBrowserTz');
    expect(el().textContent).not.toContain('calendar.timezoneHint');
  });

  describe('weeks ahead (special days)', () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] });
      // Середа 25.11, 12:00 за Києвом.
      vi.setSystemTime(new Date('2026-11-25T10:00:00.000Z'));
    });
    afterEach(() => vi.useRealTimers());

    const tueEvening: AvailabilityDto = {
      ...empty,
      slots: [{ weekday: 1, startMin: 1140, endMin: 1380 }],
    };
    const next = async () => {
      button('week-next').click();
      await settle();
      flushGameBusy();
      await settle();
    };
    const dayHead = (d: number) => el().querySelectorAll<HTMLElement>('.row.head .day')[d]!;

    it('the typical week first; arrows show dated weeks with their own busy window', async () => {
      await setup('save', tueEvening);
      expect(el().querySelector('.week-title')!.textContent).toContain('calendar.weeks.typical');
      expect(button('week-prev').disabled).toBe(true);
      expect(el().querySelector('.row.head .date')).toBeNull();
      await next();
      expect(busyParams).toEqual({
        from: '2026-11-22T22:00:00.000Z',
        to: '2026-11-29T22:00:00.000Z',
      });
      expect(el().querySelector('.week-title')!.textContent).toContain('calendar.weeks.rel1');
      expect(dayHead(0).querySelector('.date')!.textContent).toContain('23');
      // Пн і вт уже минули — заблоковані; типовий вівторок видно.
      expect(dayHead(1).classList).toContain('locked');
      expect(dayHead(2).classList).not.toContain('locked');
      expect(mark(1, 38)).toBe('free');
      expect(cell(1, 38).getAttribute('aria-label')).toContain('24.11');
    });

    it('a change in a dated week becomes a special day; save sends it; the typical week stays', async () => {
      await setup('save', tueEvening);
      await next();
      await next(); // 30.11 – 6.12
      await edit();
      cell(3, 38).focus();
      key(cell(3, 38), ' ');
      await settle();
      expect(mark(3, 38)).toBe('free');
      expect(dayHead(3).classList).toContain('special');
      expect(dayHead(3).querySelector('.reset-day')).not.toBeNull();

      button('save').click();
      await settle();
      const put = http.expectOne((r) => r.method === 'PUT');
      expect(put.request.body).toEqual({
        slots: [{ weekday: 1, startMin: 1140, endMin: 1380 }],
        busySlots: [],
        busyDates: [],
        days: [{ date: '2026-12-03', slots: [{ startMin: 1140, endMin: 1170 }], busySlots: [] }],
      });
      put.flush({ ...tueEvening, days: put.request.body.days });
      await settle();
      expect(mark(3, 38)).toBe('free');
      // Типовий тиждень: четвер як був — невідомо.
      button('week-typical').click();
      await settle();
      flushGameBusy();
      await settle();
      expect(mark(3, 38)).toBeNull();
    });

    it('a day changed back to the typical one, or reset, is no longer special', async () => {
      await setup('save', {
        ...tueEvening,
        days: [{ date: '2026-12-01', slots: [], busySlots: [] }],
      });
      await next();
      await next();
      // Вівторок 1.12 особливий: вечір невідомий.
      expect(mark(1, 38)).toBeNull();
      expect(dayHead(1).classList).toContain('special');
      await edit();
      dayHead(1).querySelector<HTMLButtonElement>('.reset-day')!.click();
      await settle();
      expect(mark(1, 38)).toBe('free');
      expect(dayHead(1).classList).not.toContain('special');
      expect(announce).toHaveBeenCalledWith('calendar.weeks.dayReset', 'polite');
    });

    it('busy dates show as a whole busy day that cannot be painted', async () => {
      await setup('save', { ...tueEvening, busyDates: ['2026-12-02'] });
      await next();
      await next();
      expect(mark(2, 10)).toBe('busy');
      expect(dayHead(2).classList).toContain('locked');
      await edit();
      cell(2, 10).focus();
      key(cell(2, 10), ' ');
      await settle();
      expect(mark(2, 10)).toBe('busy');
      expect(dayHead(2).classList).not.toContain('special');
    });
  });

  describe('game sessions', () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] });
      // Середа, 12:00 за Києвом (UTC+2).
      vi.setSystemTime(new Date('2026-11-25T10:00:00.000Z'));
    });
    afterEach(() => vi.useRealTimers());

    const session: GameBusyDto = {
      gameId: 3,
      gameTitle: 'Туман над Дніпром',
      sessionId: 12,
      // Чт 26.11, 19:00–22:00 за Києвом.
      start: '2026-11-26T17:00:00.000Z',
      end: '2026-11-26T20:00:00.000Z',
    };

    it('requests the next 7 days from the start of today in the account zone', async () => {
      await setup('save');
      expect(busyParams).toEqual({
        from: '2026-11-24T22:00:00.000Z',
        to: '2026-12-01T22:00:00.000Z',
      });
      expect(el().querySelector('.legend')!.textContent).toContain('calendar.gameBusy.legend');
    });

    it('busy cells are hatched, labelled with the game title and keep free time editable', async () => {
      await setup('save', null, [session]);
      const busy = cell(3, 38);
      expect(busy.classList).toContain('game-busy');
      expect(busy.getAttribute('aria-label')).toContain('Туман над Дніпром');
      expect(busy.getAttribute('title')).toBe(
        'calendar.gameBusy.cell: Туман над Дніпром, 26.11, 19:00–22:00',
      );
      expect(busy.getAttribute('aria-label')).toContain('26.11, 19:00–22:00');
      expect(cell(3, 43).classList).toContain('game-busy');
      expect(cell(3, 44).classList).not.toContain('game-busy');
      expect(cell(3, 37).classList).not.toContain('game-busy');
      expect(cell(3, 44).getAttribute('aria-label')).not.toContain('Туман');
      // Сесія — не вільний час: позначка не змінює слотів.
      expect(mark(3, 38)).toBeNull();
      expect(el().querySelector('.legend .swatch.game-busy')).not.toBeNull();
      expect(el().querySelector('.busy-note')!.textContent).toContain('calendar.gameBusy.note');
    });

    it('skips ended sessions and refreshes every 5 minutes with a moving window', async () => {
      vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
      vi.setSystemTime(new Date('2026-11-25T21:58:00.000Z')); // 23:58 за Києвом
      const ended = {
        ...session,
        start: '2026-11-25T18:00:00.000Z',
        end: '2026-11-25T21:00:00.000Z',
      };
      await setup('save', null, [ended, session]);
      expect(cell(2, 40).classList).not.toContain('game-busy'); // ср 20:00 — уже минула
      expect(cell(3, 38).classList).toContain('game-busy');

      vi.advanceTimersByTime(5 * 60_000); // 00:03 четверга — нова доба
      await settle();
      flushGameBusy([]);
      await settle();
      expect(busyParams!.from).toBe('2026-11-25T22:00:00.000Z');
      expect(busyParams!.to).toBe('2026-12-02T22:00:00.000Z');
      expect(cell(3, 38).classList).not.toContain('game-busy');
    });
  });

  describe('connected calendar', () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-11-25T10:00:00.000Z'));
    });
    afterEach(() => vi.useRealTimers());

    const event: ImportBusyDto = {
      start: '2026-11-26T12:00:00.000Z', // чт 14:00–16:00 за Києвом
      end: '2026-11-26T14:00:00.000Z',
    };

    it('its events are hatched like sessions, titled as the connected calendar', async () => {
      await setup('save', null, [], [event]);
      expect(cell(3, 28).classList).toContain('game-busy');
      expect(cell(3, 32).classList).not.toContain('game-busy');
      expect(cell(3, 28).getAttribute('title')).toBe(
        'calendar.gameBusy.cell: calendar.gameBusy.imported, 26.11, 14:00–16:00',
      );
      expect(mark(3, 28)).toBeNull();
    });

    it('refreshBusy rereads it; one failed source keeps the other and its last data', async () => {
      await setup('save', null, [], [event]);
      fixture.componentInstance.refreshBusy();
      flushGameBusy([], []);
      await settle();
      expect(cell(3, 28).classList).not.toContain('game-busy');
      fixture.componentInstance.refreshBusy();
      flushGameBusy([], [event]);
      await settle();
      fixture.componentInstance.refreshBusy();
      http.expectOne((r) => r.url === importBusyUrl).flush(null, { status: 404, statusText: '' });
      http.expectOne((r) => r.url === gameBusyUrl).flush([]);
      await settle();
      expect(cell(3, 28).classList).toContain('game-busy');
    });

    it('a late answer of an older request does not replace the newer one', async () => {
      await setup('save');
      fixture.componentInstance.refreshBusy();
      const oldI = http.expectOne((r) => r.url === importBusyUrl);
      const oldG = http.expectOne((r) => r.url === gameBusyUrl);
      fixture.componentInstance.refreshBusy();
      flushGameBusy([], [event]);
      oldI.flush([]);
      oldG.flush([]);
      await settle();
      expect(cell(3, 28).classList).toContain('game-busy');
    });
  });

  describe('busy brush', () => {
    it('drags busy time, replaces free, erases its own kind, saves both', async () => {
      await setup('save', {
        ...empty,
        slots: [{ weekday: 1, startMin: 1140, endMin: 1260 }], // вт 19–21
        busySlots: [{ weekday: 2, startMin: 540, endMin: 570 }], // ср 9:00–9:30
      });
      await edit();
      expect(mark(1, 38)).toBe('free');
      expect(mark(2, 18)).toBe('busy');
      expect(cell(2, 18).classList).toContain('taken');
      expect(cell(2, 18).getAttribute('aria-label')).toContain('calendar.cell.busy');
      await brush('busy');
      // Починаючи з вільної клітинки — ставить зайняте.
      pointer('pointerdown', cell(1, 40));
      pointer('pointerenter', cell(1, 43));
      pointer('pointerup', document);
      // Починаючи із зайнятої — стирає.
      pointer('pointerdown', cell(2, 18));
      pointer('pointerup', document);
      await settle();
      expect([mark(1, 39), mark(1, 40), mark(1, 43), mark(2, 18)]).toEqual([
        'free',
        'busy',
        'busy',
        null,
      ]);
      button('save').click();
      await settle();
      const put = http.expectOne((r) => r.method === 'PUT');
      expect(put.request.body).toEqual({
        slots: [{ weekday: 1, startMin: 1140, endMin: 1200 }],
        busySlots: [{ weekday: 1, startMin: 1200, endMin: 1320 }],
        busyDates: [],
        days: [],
      });
      put.flush({ ...empty, ...put.request.body });
      await settle();
      expect(button('save').disabled).toBe(true);
      expect(mark(1, 40)).toBe('busy');
    });

    it('an old server that drops busy time is an error: the marks stay unsaved', async () => {
      await setup('save');
      await edit();
      await brush('busy');
      pointer('pointerdown', cell(1, 10));
      pointer('pointerup', document);
      await settle();
      button('save').click();
      await settle();
      http.expectOne((r) => r.method === 'PUT').flush(empty);
      await settle();
      expect(mark(1, 10)).toBe('busy');
      expect(el().querySelector('[role=alert]')!.textContent).toContain('calendar.saveError');
      expect(button('save').disabled).toBe(false);
    });

    it('«Стерти» clears any mark; keyboard follows the brush', async () => {
      await setup('custom', {
        ...empty,
        slots: [{ weekday: 1, startMin: 1140, endMin: 1200 }],
        busySlots: [{ weekday: 1, startMin: 1200, endMin: 1260 }],
      });
      await brush('erase');
      pointer('pointerdown', cell(1, 38));
      pointer('pointerenter', cell(1, 40));
      pointer('pointerup', document);
      await settle();
      expect([mark(1, 38), mark(1, 40), mark(1, 41)]).toEqual([null, null, 'busy']);

      await brush('busy');
      key(cell(3, 10), ' '); // фокус редактора — з клітинки за замовчуванням
      cell(3, 10).focus();
      key(cell(3, 10), ' ');
      await settle();
      expect(mark(3, 10)).toBe('busy');
      key(cell(3, 10), 'ArrowDown', true);
      await settle();
      expect(mark(3, 11)).toBe('busy');
    });

    it('paint mode: changing the brush starts a new action', async () => {
      await setup('custom', empty);
      tap(1, 1);
      await brush('busy');
      expect(el().querySelector('.paint-status')).toBeNull();
      tap(1, 2);
      tap(1, 1);
      await settle();
      expect(el().querySelector('.paint-status')!.textContent).toContain(
        'calendar.paint.action.busy',
      );
      expect([mark(1, 1), mark(1, 2)]).toEqual(['busy', 'busy']);
      await brush('erase');
      tap(1, 2);
      await settle();
      expect(mark(1, 2)).toBeNull();
    });

    it('templates: workdays busy keep free time; «Решту — зайнято» fills only the empty cells', async () => {
      await setup('custom', {
        ...empty,
        slots: [{ weekday: 0, startMin: 600, endMin: 660 }],
      });
      button('tpl-workdays').click();
      await settle();
      expect([mark(0, 18), mark(0, 20), mark(0, 36), mark(5, 20)]).toEqual([
        'busy',
        'free',
        null,
        null,
      ]);
      button('tpl-rest-busy').click();
      await settle();
      expect([mark(0, 20), mark(0, 36), mark(5, 20)]).toEqual(['free', 'busy', 'busy']);
      expect(button('tpl-rest-busy').getAttribute('aria-disabled')).toBe('true');
      button('tpl-weekends').click(); // вільний шаблон перекриває зайняте
      await settle();
      expect(mark(5, 24)).toBe('free');
      button('apply').click();
      await settle();
      const { slots, busySlots } = emitted[0]!;
      expect(slots.length).toBeGreaterThan(0);
      const minutes = [...slots, ...busySlots!].reduce((n, x) => n + x.endMin - x.startMin, 0);
      expect(minutes).toBe(7 * 1440);
    });
  });

  describe('edit mode («Фарбувати»)', () => {
    const active = () => button('paint-toggle').classList.contains('active');

    it('save: off at first — mouse, touch and keyboard change nothing, focus still moves', async () => {
      await setup('save', {
        ...empty,
        slots: [{ weekday: 1, startMin: 1140, endMin: 1200 }], // 38, 39
      });
      expect(active()).toBe(false);
      expect(el().querySelector('[role=grid]')!.getAttribute('aria-readonly')).toBe('true');
      for (const cls of ['.brushes', '.templates', '.paint-hint']) {
        expect(el().querySelector(cls)).toBeNull();
      }
      pointer('pointerdown', cell(1, 38));
      pointer('pointerenter', cell(1, 45));
      pointer('pointerup', document);
      expect(tap(2, 5).defaultPrevented).toBe(false);
      cell(1, 39).focus();
      key(cell(1, 39), ' ');
      key(cell(1, 39), 'Enter');
      key(cell(1, 39), 'ArrowDown', true);
      await settle();
      expect(document.activeElement).toBe(cell(1, 40));
      expect([mark(1, 38), mark(1, 39), mark(1, 40), mark(1, 45), mark(2, 5)]).toEqual([
        'free',
        'free',
        null,
        null,
        null,
      ]);
      expect(button('save').disabled).toBe(true);
    });

    it('on: shows the tools; a mouse click paints one cell, once', async () => {
      await setup('save');
      await edit();
      expect(el().querySelector('[role=grid]')!.getAttribute('aria-readonly')).toBe('false');
      expect(el().querySelector('.brushes')).not.toBeNull();
      expect(el().querySelector('.templates')).not.toBeNull();
      pointer('pointerdown', cell(1, 10));
      pointer('pointerup', document);
      cell(1, 10).dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
      await settle();
      expect(mark(1, 10)).toBe('free');
    });

    it('custom: on at once (the person has just asked to change it)', async () => {
      await setup('custom', empty);
      expect(active()).toBe(true);
    });

    it('touch: the first tap decides «add» for the following taps', async () => {
      await setup('custom', {
        ...empty,
        slots: [{ weekday: 2, startMin: 600, endMin: 660 }], // ср 10:00–11:00
      });
      tap(1, 38);
      await settle();
      expect(mark(1, 38)).toBe('free');
      expect(el().querySelector('.paint-status')!.textContent).toContain(
        'calendar.paint.action.free',
      );
      // Уже позначена клітинка в режимі «ставити» лишається позначеною.
      tap(2, 20);
      tap(1, 39);
      await settle();
      expect(mark(2, 20)).toBe('free');
      expect(mark(1, 39)).toBe('free');
    });

    it('touch: the first tap on a marked cell decides «erase»; «Готово» resets the rule', async () => {
      await setup('custom', {
        ...empty,
        slots: [{ weekday: 2, startMin: 600, endMin: 720 }], // ср 10:00–12:00
      });
      tap(2, 20);
      await settle();
      expect(mark(2, 20)).toBeNull();
      expect(el().querySelector('.paint-status')!.textContent).toContain(
        'calendar.paint.action.erase',
      );
      tap(2, 21);
      tap(4, 10); // порожня клітинка в режимі «стирати» лишається порожньою
      await settle();
      expect(mark(2, 21)).toBeNull();
      expect(mark(4, 10)).toBeNull();
      expect(mark(2, 22)).toBe('free');

      button('paint-done').click();
      await settle();
      expect(el().querySelector('.paint-status')).toBeNull();
      tap(4, 10); // новий перший дотик — тепер «ставити»
      await settle();
      expect(mark(4, 10)).toBe('free');
    });

    it('touch never starts a drag or blocks scrolling; turning the mode off resets the rule', async () => {
      await setup('custom', empty);
      const down = new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 });
      Object.defineProperty(down, 'pointerType', { value: 'touch' });
      cell(1, 10).dispatchEvent(down);
      expect(down.defaultPrevented).toBe(false);
      pointer('pointerenter', cell(1, 14));
      pointer('pointerup', document);
      await settle();
      expect([mark(1, 10), mark(1, 14)]).toEqual([null, null]);

      tap(1, 10);
      await settle();
      button('paint-toggle').click(); // вимкнути
      await settle();
      expect(active()).toBe(false);
      tap(1, 12);
      await settle();
      expect(mark(1, 12)).toBeNull();
      await edit();
      tap(1, 10); // перший дотик після нового ввімкнення — «стирати»
      await settle();
      expect(mark(1, 10)).toBeNull();
    });

    it('while editing the toggle reads «Зберегти» and, in custom mode, just ends editing', async () => {
      await setup('custom', empty);
      expect(button('paint-toggle').textContent).toContain('calendar.paint.save');
      tap(1, 10);
      await settle();
      button('paint-toggle').click();
      await settle();
      expect(button('paint-toggle').textContent).toContain('calendar.paint.toggle');
      expect(el().querySelector('.paint-hint')).toBeNull();
      expect(mark(1, 10)).toBe('free'); // клітинки лишаються
      expect(emitted).toEqual([]); // застосування — окремою кнопкою
    });

    it('announces turning the mode on and off', async () => {
      await setup('save');
      await edit();
      expect(announce).toHaveBeenCalledWith('calendar.paint.on', 'polite');
      button('paint-toggle').click();
      await settle();
      expect(announce).toHaveBeenCalledWith('calendar.paint.off', 'polite');
    });

    it('in save mode both «Зберегти» buttons save and end editing', async () => {
      await setup('save');
      for (const cls of ['paint-toggle', 'save']) {
        await edit();
        tap(1, cls === 'save' ? 20 : 38);
        await settle();
        button(cls).click();
        await settle();
        const put = http.expectOne((r) => r.method === 'PUT' && r.url === '/api/me/availability');
        put.flush({ ...empty, ...put.request.body });
        await settle();
        expect(active()).toBe(false);
        expect(button('save').disabled).toBe(true);
      }
    });

    it('in save mode with no changes «Зберегти» only ends editing (no request)', async () => {
      await setup('save');
      await edit();
      button('paint-toggle').click();
      await settle();
      http.expectNone((r) => r.method === 'PUT');
      expect(active()).toBe(false);
    });

    it('a failed save keeps the marks: «Зберегти» below stays available', async () => {
      await setup('save');
      await edit();
      tap(1, 38);
      await settle();
      button('paint-toggle').click();
      await settle();
      http.expectOne((r) => r.method === 'PUT').flush(null, { status: 500, statusText: 'x' });
      await settle();
      expect(mark(1, 38)).toBe('free');
      expect(button('save').disabled).toBe(false);
    });

    it('keyboard Enter toggles the focused cell once (no double toggle from click)', async () => {
      await setup('custom', empty);
      const c = cell(1, 38);
      c.focus();
      key(c, 'Enter');
      // Синтетичний клік клавіатури (detail 0) — не повторне перемикання.
      c.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));
      await settle();
      expect(mark(1, 38)).toBe('free');
      key(cell(1, 38), ' ');
      await settle();
      expect(mark(1, 38)).toBeNull();
    });
  });

  describe('templates', () => {
    it('«Будні вечори» adds Mon–Fri 18:00–22:00 to the existing slots and announces it', async () => {
      await setup('custom', {
        ...empty,
        slots: [
          { weekday: 0, startMin: 600, endMin: 720 }, // пн 10–12
          { weekday: 1, startMin: 1260, endMin: 1380 }, // вт 21–23 (перетин)
          { weekday: 6, startMin: 540, endMin: 600 }, // нд 9–10
        ],
      });
      button('tpl-weekday-evenings').click();
      await settle();
      button('apply').click();
      await settle();
      expect(emitted[0]!.slots).toEqual([
        { weekday: 0, startMin: 600, endMin: 720 },
        { weekday: 0, startMin: 1080, endMin: 1320 },
        { weekday: 1, startMin: 1080, endMin: 1380 },
        { weekday: 2, startMin: 1080, endMin: 1320 },
        { weekday: 3, startMin: 1080, endMin: 1320 },
        { weekday: 4, startMin: 1080, endMin: 1320 },
        { weekday: 6, startMin: 540, endMin: 600 },
      ]);
      expect(announce).toHaveBeenCalledWith('calendar.templates.weekdayEveningsAdded', 'polite');
    });

    it('«Вихідні» adds Sat–Sun 12:00–22:00 and keeps other slots', async () => {
      await setup('save', { ...empty, slots: [{ weekday: 5, startMin: 1260, endMin: 1440 }] });
      await edit();
      button('tpl-weekends').click();
      await settle();
      button('save').click();
      await settle();
      const put = http.expectOne((r) => r.method === 'PUT' && r.url === '/api/me/availability');
      expect(put.request.body.slots).toEqual([
        { weekday: 5, startMin: 720, endMin: 1440 },
        { weekday: 6, startMin: 720, endMin: 1320 },
      ]);
      put.flush({ ...empty, slots: put.request.body.slots });
      await settle();
      expect(announce).toHaveBeenCalledWith('calendar.templates.weekendsAdded', 'polite');
    });

    it('«Очистити» asks for confirmation and clears only after it', async () => {
      const initial = { ...empty, slots: [{ weekday: 1 as const, startMin: 1140, endMin: 1380 }] };
      await setup('custom', initial);
      confirmResult = false;
      button('clear').click();
      await settle();
      expect(dialogOpen).toHaveBeenCalledTimes(1);
      expect(dialogOpen.mock.calls[0]![1].data).toMatchObject({
        title: 'calendar.clearConfirm.title',
        confirm: 'calendar.clearConfirm.confirm',
        danger: true,
      });
      expect(mark(1, 38)).toBe('free');

      confirmResult = true;
      button('clear').click();
      await settle();
      expect(mark(1, 38)).toBeNull();
      expect(button('clear').disabled).toBe(true);
      expect(announce).toHaveBeenCalledWith('calendar.cleared', 'polite');
    });
  });
});

describe('centerOnHour', () => {
  it('scrolls so that the hour row is in the middle of the visible area (under the sticky head)', () => {
    const scroller = document.createElement('div');
    scroller.innerHTML = '<div class="row head"></div>' + '<div class="row"></div>'.repeat(48);
    const rows = scroller.querySelectorAll<HTMLElement>('.row:not(.head)');
    rows.forEach((r, i) => Object.defineProperty(r, 'offsetTop', { value: 30 + i * 16 }));
    Object.defineProperty(scroller.querySelector('.head')!, 'offsetHeight', { value: 30 });
    Object.defineProperty(scroller, 'clientHeight', { value: 430 });
    centerOnHour(scroller, SCROLL_CENTER_HOUR);
    // 15:00 — рядок 30: offsetTop 510; видно 400 px під шапкою → 510 − 30 − 200.
    expect(SCROLL_CENTER_HOUR).toBe(15);
    expect(scroller.scrollTop).toBe(280);
  });
});
