import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  afterRenderEffect,
  computed,
  effect,
  inject,
  input,
  linkedSignal,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { LiveAnnouncer } from '@angular/cdk/a11y';
import { toSignal } from '@angular/core/rxjs-interop';
import { MatButtonModule } from '@angular/material/button';
import { MatButtonToggleModule } from '@angular/material/button-toggle';
import { MatDatepickerModule, type MatDatepickerInputEvent } from '@angular/material/datepicker';
import { MatDialog } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import {
  AVAILABILITY_WEEKS_AHEAD,
  localDate,
  type AvailabilityDayDto,
  type AvailabilityDto,
  type GameBusyDto,
  type ImportBusyDto,
} from '@nri/shared';
import { catchError, firstValueFrom, forkJoin, map, of } from 'rxjs';
import { AuthStore } from '../../../core/auth/auth.store';
import { trackUnsaved } from '../../../core/unsaved/unsaved-changes';
import { AvailabilityApi } from '../../../core/availability/availability.api';
import { CalendarApi } from '../../../core/calendar/calendar.api';
import { formatHours } from '../../../core/i18n/duration';
import { browserTimeZone, fromIsoDate, provideUkDates, toIsoDate } from '../../../core/i18n/dates';
import {
  CELLS_PER_DAY,
  CELL_MINUTES,
  DAYS,
  WEEKDAY_EVENINGS,
  WEEKENDS,
  WORKDAYS,
  cellIndex,
  cellsToSlots,
  datesWindow,
  dayCellsToRanges,
  formatMinutes,
  gameBusyCells,
  gameBusyWindow,
  rangesToDayCells,
  slotsToCells,
  weekDates,
  withTemplate,
  type Mark,
  type WeekTemplate,
} from './availability-grid';
import {
  ConfirmDialog,
  type ConfirmDialogData,
} from '../../../shared/confirm-dialog/confirm-dialog';

/** Як часто оновлювати зайнятість від ігор і з підключеного календаря, мс. */
const GAME_BUSY_REFRESH_MS = 5 * 60_000;
/** Найбільше зайнятих дат (обмеження бекенду). */
const MAX_BUSY_DATES = 366;
/** Крок PageUp/PageDown, клітинок (4 год). */
const PAGE_STEP = 8;
/** Клітинка, з якої починається клавіатурна навігація (Пн 18:00). */
const DEFAULT_FOCUS = cellIndex(0, 36);

/** Шаблони тижня: кнопка → проміжки й повідомлення для читача екрана. */
const TEMPLATES = {
  weekdayEvenings: {
    template: WEEKDAY_EVENINGS,
    announce: 'calendar.templates.weekdayEveningsAdded',
  },
  weekends: { template: WEEKENDS, announce: 'calendar.templates.weekendsAdded' },
  workdays: { template: WORKDAYS, mark: 'busy', announce: 'calendar.templates.workdaysAdded' },
} satisfies Record<string, { template: WeekTemplate; mark?: 'free' | 'busy'; announce: string }>;

/** Пензель: що ставить дотик чи протягування. */
type Brush = 'free' | 'busy' | 'erase';
const BRUSHES: readonly Brush[] = ['free', 'busy', 'erase'];

interface Point {
  day: number;
  cell: number;
}

/** Виділення протягуванням: прямокутник від `from` до `to` отримує значення `value`. */
interface Drag {
  from: Point;
  to: Point;
  value: Mark;
}

const MARK_KEYS = ['calendar.cell.free', 'calendar.cell.busy', 'calendar.cell.unknown'];

const sameMarks = (a: readonly Mark[], b: readonly Mark[]) =>
  a.length === b.length && a.every((m, i) => m === b[i]);

const shortDate = new Intl.DateTimeFormat('uk-UA', {
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
});
/** «8 груд.» для `YYYY-MM-DD`. */
const dayLabel = (iso: string) => shortDate.format(new Date(`${iso}T00:00:00Z`));

let nextId = 0;

function inRect(d: Drag, day: number, cell: number): boolean {
  return (
    day >= Math.min(d.from.day, d.to.day) &&
    day <= Math.max(d.from.day, d.to.day) &&
    cell >= Math.min(d.from.cell, d.to.cell) &&
    cell <= Math.max(d.from.cell, d.to.cell)
  );
}

/** Година посередині сітки при відкритті: видно і день, і вечір; решта — прокруткою вгору чи вниз. */
export const SCROLL_CENTER_HOUR = 15;

/** Прокрутити сітку так, щоб рядок години `hour` був посередині видимої області. */
export function centerOnHour(scroller: HTMLElement, hour: number): void {
  const rows = scroller.querySelectorAll<HTMLElement>('.row:not(.head)');
  const row = rows[hour * (60 / CELL_MINUTES)];
  if (!row) return;
  const head = scroller.querySelector<HTMLElement>('.row.head')?.offsetHeight ?? 0;
  const visible = scroller.clientHeight - head;
  scroller.scrollTop = Math.max(0, row.offsetTop - head - visible / 2);
}

/**
 * Тижневий календар: сітка 7 × 48 клітинок по 30 хв (вільний, зайнятий час, порожнє —
 * «невідомо») і список зайнятих дат.
 *
 * - Пензель «Вільний» / «Зайнятий» / «Стерти» визначає, що ставить дія; почавши з клітинки з
 *   тією самою позначкою — знімає її.
 * - Редагування — лише в режимі «Фарбувати»: поза ним немає пензлів і шаблонів, а клітинки
 *   (`aria-readonly`) показують стан і приймають фокус.
 * - Миша/перо: протягування виділяє прямокутник. Дотик: торкання (протягування пальцем лишається
 *   прокруткою, жодного `preventDefault`); перший дотик визначає дію (ставити чи стирати) для
 *   наступних, доки режим чи пензель не змінено або не натиснуто «Готово».
 * - Шаблони (`withTemplate`) і «Решту — зайнято» (порожні клітинки); «Очистити» — з підтвердженням.
 * - Клавіатура (стан клітинки — в її підписі): стрілки, Home/End, PageUp/PageDown — рух;
 *   пробіл/Enter — пензель; Shift+стрілка — протягнути те саме значення далі.
 * - `save`: штриховка найближчих 7 днів — сесії ігор і події підключеного календаря.
 * - `save`: кнопка «Зберегти» → `PUT /api/me/availability`. Сітка — у поясі акаунта (R5),
 *   змінити його можна лише в налаштуваннях акаунта; календар пояс не змінює.
 *   `custom`: «Застосувати до пошуку» лише віддає календар через `changed`, нічого не зберігає.
 */
@Component({
  selector: 'nri-availability-editor',
  imports: [
    MatButtonModule,
    MatButtonToggleModule,
    MatDatepickerModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    TranslatePipe,
  ],
  providers: [provideUkDates()],
  templateUrl: './availability-editor.html',
  styleUrl: './availability-editor.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '(document:pointerup)': 'endDrag()',
    '(document:pointercancel)': 'drag.set(null)',
  },
})
export class AvailabilityEditor {
  private readonly api = inject(AvailabilityApi);
  private readonly calendarApi = inject(CalendarApi);
  private readonly auth = inject(AuthStore);
  private readonly translate = inject(TranslateService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly dialog = inject(MatDialog);
  private readonly announcer = inject(LiveAnnouncer);

  /** `save` — сторінка «Мій календар»; `custom` — календар лише для поточного пошуку. */
  readonly mode = input<'save' | 'custom'>('save');
  /** Початкові дані; `null` — завантажити збережений календар. */
  readonly initial = input<AvailabilityDto | null>(null);
  /** `save`: збережений календар; `custom`: календар для застосування до пошуку. */
  readonly changed = output<AvailabilityDto>();

  protected readonly uid = `nri-availability-${nextId++}`;
  protected readonly days = Array.from({ length: DAYS }, (_, d) => d);
  protected readonly rows = Array.from({ length: CELLS_PER_DAY }, (_, c) => c);
  protected readonly times = Array.from({ length: CELLS_PER_DAY + 1 }, (_, c) =>
    formatMinutes(c * CELL_MINUTES),
  );
  protected readonly today = new Date(new Date().setHours(0, 0, 0, 0));
  protected readonly maxBusy = MAX_BUSY_DATES;

  protected readonly state = signal<'loading' | 'ready' | 'error'>('loading');
  protected readonly cells = signal<Mark[]>(slotsToCells([]));
  protected readonly brushes = BRUSHES;
  protected readonly brush = signal<Brush>('free');
  protected readonly busyDates = signal<string[]>([]);
  protected readonly timezone = signal('');
  /**
   * Який тиждень у сітці: 0 — типовий (повторюється щотижня), 1 — поточний, далі — наступні
   * (до `AVAILABILITY_WEEKS_AHEAD`). Лише `save`.
   */
  protected readonly week = signal(0);
  protected readonly weeksAhead = AVAILABILITY_WEEKS_AHEAD;
  /** Особливі дні: дата → 48 позначок; замінюють типовий тиждень на свою дату. */
  protected readonly overrides = signal<ReadonlyMap<string, readonly Mark[]>>(new Map());
  /** Сьогодні в поясі календаря. */
  protected readonly todayIso = computed(() => localDate(new Date(), this.timezone() || 'UTC'));
  /** Дати тижня в сітці або `null` для типового. */
  protected readonly dates = computed(() =>
    this.week() === 0 ? null : weekDates(this.todayIso(), this.week()),
  );
  /** «1–7 груд.» для поточного тижня сітки. */
  protected readonly weekLabel = computed(() => {
    const d = this.dates();
    return d ? `${dayLabel(d[0]!)} – ${dayLabel(d[6]!)}` : '';
  });
  /** Підписи дат у шапці: «8.12» (вузькі колонки на телефоні). */
  protected readonly dateLabels = computed(
    () => this.dates()?.map((iso) => `${Number(iso.slice(8))}.${iso.slice(5, 7)}`) ?? null,
  );
  /** Чи можна змінювати день сітки: не минулий і не зайнятий цілий день. */
  protected readonly editable = computed(() => {
    const d = this.dates();
    if (!d) return this.days.map(() => true);
    const busy = new Set(this.busyDates());
    return d.map((iso) => iso >= this.todayIso() && !busy.has(iso));
  });
  /** Позначки сітки: типовий тиждень або конкретний з особливими днями й зайнятими датами. */
  protected readonly viewCells = computed<Mark[]>(() => {
    const base = this.cells();
    const d = this.dates();
    if (!d) return base;
    const over = this.overrides();
    const busy = new Set(this.busyDates());
    return d.flatMap((iso, day) => {
      if (busy.has(iso)) return new Array<Mark>(CELLS_PER_DAY).fill('busy');
      return [...(over.get(iso) ?? base.slice(day * CELLS_PER_DAY, (day + 1) * CELLS_PER_DAY))];
    });
  });
  protected readonly drag = signal<Drag | null>(null);
  protected readonly focused = signal(DEFAULT_FOCUS);
  protected readonly saving = signal(false);
  protected readonly message = signal<{ kind: 'error' | 'info'; key: string } | null>(null);
  /** Знімок останнього збереженого/завантаженого стану — для «є незбережені зміни». */
  private readonly snapshot = signal('');
  /**
   * Режим «Фарбувати» — редагування: поза ним клітинки лише показують стан. У `custom` (календар
   * для пошуку, який щойно попросили змінити) ввімкнений одразу.
   */
  protected readonly paintMode = linkedSignal(() => this.mode() === 'custom');
  /** Чим востаннє натиснули на клітинку: дотик малює кліком, миша й перо — протягуванням. */
  private lastPointer = '';
  /** Дія режиму «Фарбувати», визначена першим тапом: позначка або «стерти»; `null` — ще немає. */
  protected readonly paintAction = signal<Brush | null>(null);
  /** Значення, яке Shift+стрілка «протягує» далі. */
  private paintValue: Mark = 'free';
  /**
   * `save`: сесії ігор і події підключеного календаря («Назва, 27.11, 19:00–23:00»), що
   * припадають на клітинку в найближчі 7 днів. Лише показ — позначок тижня вони не змінюють.
   */
  protected readonly gameBusy = signal<string[][]>(gameBusyCells([], 'UTC'));
  /** Пояс, для якого зайнятість уже запитано. */
  private gameBusyZone: string | null = null;
  /** Номер останнього запиту зайнятості: пізня відповідь старішого не перекриває новішої. */
  private gameBusyRun = 0;
  private lastGames: GameBusyDto[] = [];
  private lastImported: ImportBusyDto[] = [];

  private readonly weekdayNames = toSignal(
    this.translate
      .stream(this.days.map((d) => `games.weekdaysLong.${d}`))
      .pipe(map((t: Record<string, string>) => this.days.map((d) => t[`games.weekdaysLong.${d}`]))),
    { initialValue: this.days.map(String) },
  );

  /** Що показати в кожній клітинці (з урахуванням протягування, що триває). */
  protected readonly display = computed(() => {
    const d = this.drag();
    const cells = this.viewCells();
    if (!d) return cells;
    return cells.map((on, i) =>
      inRect(d, Math.floor(i / CELLS_PER_DAY), i % CELLS_PER_DAY) ? d.value : on,
    );
  });
  /** Підказка клітинки із сесіями (по сесії на рядок) або `null`. */
  protected readonly busyTitles = computed(() => {
    const prefix = this.busyPrefix();
    return this.gameBusy().map((list) =>
      list.length ? list.map((x) => `${prefix}: ${x}`).join('\n') : null,
    );
  });
  private readonly busyPrefix = toSignal(
    this.translate.stream('calendar.gameBusy.cell').pipe(map(String)),
    { initialValue: '' },
  );
  private readonly markNames = toSignal(
    this.translate.stream(MARK_KEYS).pipe(map((t: Record<string, string>) => t)),
    { initialValue: {} as Record<string, string> },
  );
  /** Підписи клітинок для читачів екрана: «Вівторок, 19:00–19:30, вільно. Зайнято: …». */
  protected readonly labels = computed(() => {
    const names = this.weekdayNames();
    const dates = this.dateLabels();
    const busy = this.gameBusy();
    const prefix = this.busyPrefix();
    const marks = this.display();
    const markNames = this.markNames();
    return this.days.map((d) =>
      this.rows.map((c) => {
        const mark = markNames[`calendar.cell.${marks[cellIndex(d, c)] ?? 'unknown'}`] ?? '';
        const day = dates ? `${names[d]} ${dates[d]}` : names[d];
        const base = `${day}, ${this.times[c]}–${this.times[c + 1]}, ${mark}`;
        const games = busy[cellIndex(d, c)]!;
        return games.length ? `${base}. ${prefix}: ${games.join('; ')}` : base;
      }),
    );
  });
  protected readonly selectedCount = computed(() => this.viewCells().filter(Boolean).length);
  protected readonly freeHours = computed(() => this.hours('free'));
  protected readonly busyHours = computed(() => this.hours('busy'));
  protected readonly dirty = computed(() => this.serialize() !== this.snapshot());

  /** Прокрутна область сітки; нова (перший показ, інший тиждень) — знову по центру на `SCROLL_CENTER_HOUR`. */
  private readonly scroller = viewChild<ElementRef<HTMLElement>>('scroller');
  private centered: HTMLElement | null = null;

  constructor() {
    afterRenderEffect(() => {
      const el = this.scroller()?.nativeElement;
      if (!el || el === this.centered) return;
      this.centered = el;
      centerOnHour(el, SCROLL_CENTER_HOUR);
    });
    trackUnsaved(() => this.mode() === 'save' && this.state() === 'ready' && this.dirty());
    effect(() => {
      const initial = this.initial();
      untracked(() => {
        if (initial) this.apply(initial);
        else void this.load();
      });
    });
    // Сесії переносять/скасовують, а вікно «найближчих 7 днів» зсувається з новою добою.
    const refresh = setInterval(() => {
      this.refreshBusy();
    }, GAME_BUSY_REFRESH_MS);
    inject(DestroyRef).onDestroy(() => clearInterval(refresh));
  }

  private hours(mark: 'free' | 'busy'): string {
    return formatHours(this.viewCells().filter((m) => m === mark).length * CELL_MINUTES);
  }

  /** Підключений календар змінився (підключено, оновлено, відключено) — перечитати штриховку. */
  refreshBusy(forget = false): void {
    // Після відключення невдалий запит не має лишити стару штриховку.
    if (forget) this.lastImported = [];
    if (this.mode() === 'save' && this.state() === 'ready') {
      void this.loadGameBusy(this.timezone());
    }
  }

  // ---- Тижні ----

  /** Гортання: 0 — типовий тиждень, 1…`weeksAhead + 1` — конкретні. */
  protected goWeek(step: number): void {
    const next = Math.min(this.weeksAhead + 1, Math.max(0, this.week() + step));
    if (next === this.week()) return;
    this.drag.set(null);
    this.week.set(next);
    this.paintAction.set(null);
    if (this.mode() === 'save' && this.state() === 'ready') void this.loadGameBusy(this.timezone());
  }

  /** Чи день сітки — особливий (відрізняється від типового тижня). */
  protected isSpecial(day: number): boolean {
    const d = this.dates();
    return !!d && this.overrides().has(d[day]!);
  }

  /** «Як зазвичай»: прибрати особливий день. */
  protected resetDay(day: number): void {
    const iso = this.dates()?.[day];
    if (!iso) return;
    this.overrides.update((m) => {
      const next = new Map(m);
      next.delete(iso);
      return next;
    });
    this.message.set(null);
    this.say('calendar.weeks.dayReset');
  }

  /**
   * Зміна сітки. Типовий тиждень — як є; конкретний — змінені дні стають особливими (день, що
   * збігся з типовим, перестає бути особливим), минулі й зайняті цілий день не змінюються.
   */
  private updateView(fn: (cells: Mark[]) => Mark[]): void {
    const before = this.viewCells();
    const after = fn(before);
    const dates = this.dates();
    if (!dates) {
      this.cells.set(after);
      return;
    }
    const base = this.cells();
    const editable = this.editable();
    const next = new Map(this.overrides());
    dates.forEach((iso, day) => {
      const from = day * CELLS_PER_DAY;
      const slice = after.slice(from, from + CELLS_PER_DAY);
      if (!editable[day] || sameMarks(slice, before.slice(from, from + CELLS_PER_DAY))) return;
      if (sameMarks(slice, base.slice(from, from + CELLS_PER_DAY))) next.delete(iso);
      else next.set(iso, slice);
    });
    this.overrides.set(next);
  }

  protected async load(): Promise<void> {
    this.state.set('loading');
    try {
      this.apply(await firstValueFrom(this.api.get()));
    } catch {
      this.state.set('error');
    }
  }

  private apply(a: AvailabilityDto): void {
    this.cells.set(slotsToCells(a.slots, a.busySlots));
    this.busyDates.set([...a.busyDates].sort());
    this.overrides.set(
      new Map((a.days ?? []).map((d) => [d.date, rangesToDayCells(d.slots, d.busySlots)])),
    );
    // `save`: відповідь GET/PUT містить пояс акаунта. `custom`: пояс переданого календаря.
    this.timezone.set(a.timezone || this.auth.me()?.timezone || browserTimeZone());
    this.snapshot.set(this.serialize());
    this.state.set('ready');
    if (this.mode() === 'save' && this.gameBusyZone !== this.timezone()) {
      void this.loadGameBusy(this.timezone());
    }
  }

  /**
   * Зайнятість найближчих 7 днів у поясі акаунта: сесії ігор і підключений календар. Недоступне
   * джерело не заважає іншому; без обох редактор працює як раніше.
   */
  private async loadGameBusy(tz: string): Promise<void> {
    this.gameBusyZone = tz;
    const run = ++this.gameBusyRun;
    const dates = this.dates();
    const window = dates ? datesWindow(dates, tz) : gameBusyWindow(new Date(), tz);
    const { games, imported } = await firstValueFrom(
      forkJoin({
        games: this.calendarApi.gameBusy(window.from, window.to).pipe(catchError(() => of(null))),
        imported: this.calendarApi
          .importBusy(window.from, window.to)
          .pipe(catchError(() => of(null))),
      }),
    );
    if (run !== this.gameBusyRun) return;
    if (games) this.lastGames = games;
    if (imported) this.lastImported = imported;
    if (!games || !imported) this.gameBusyZone = null;
    const gameTitle = this.translate.instant('calendar.gameBusy.imported') as string;
    this.gameBusy.set(
      gameBusyCells(
        [...this.lastGames, ...this.lastImported.map((b) => ({ ...b, gameTitle }))],
        tz,
        Date.now(),
        window,
      ),
    );
  }

  /** Поточний стан редактора як `AvailabilityDto`. */
  protected value(): AvailabilityDto {
    return {
      timezone: this.timezone(),
      slots: cellsToSlots(this.cells(), 'free'),
      busySlots: cellsToSlots(this.cells(), 'busy'),
      busyDates: this.busyDates(),
      ...(this.mode() === 'save' ? { days: this.specialDays() } : {}),
    };
  }

  /** Особливі дні від сьогодні — для збереження. */
  private specialDays(): AvailabilityDayDto[] {
    const today = this.todayIso();
    return [...this.overrides()]
      .filter(([date]) => date >= today)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, cells]) => ({
        date,
        slots: dayCellsToRanges(cells, 'free'),
        busySlots: dayCellsToRanges(cells, 'busy'),
      }));
  }

  private serialize(): string {
    return JSON.stringify(this.value());
  }

  // ---- Пензель ----

  protected setBrush(brush: Brush): void {
    this.brush.set(brush);
    this.paintAction.set(null);
    this.paintValue = brush === 'erase' ? null : brush;
  }

  /** Що зробить пензель, почавши з клітинки: поставить своє або зніме те саме. */
  private stroke(index: number): Mark {
    const brush = this.brush();
    return brush === 'erase' || this.viewCells()[index] === brush ? null : brush;
  }

  // ---- Миша / перо / дотик ----

  protected onPointerDown(event: PointerEvent, day: number, cell: number): void {
    this.lastPointer = event.pointerType;
    if (event.button !== 0 || !this.paintMode()) return;
    // Дотик лишаємо браузеру (прокрутка), позначає клік. Для миші — без виділення тексту.
    if (event.pointerType === 'touch') return;
    event.preventDefault();
    if (!this.editable()[day]) return;
    this.focusCell(cellIndex(day, cell));
    const p = { day, cell };
    this.drag.set({ from: p, to: p, value: this.stroke(cellIndex(day, cell)) });
  }

  protected onPointerEnter(day: number, cell: number): void {
    const d = this.drag();
    if (d && (d.to.day !== day || d.to.cell !== cell)) this.drag.set({ ...d, to: { day, cell } });
  }

  protected endDrag(): void {
    const d = this.drag();
    if (!d) return;
    this.drag.set(null);
    this.paintValue = d.value;
    this.updateView((cells) =>
      cells.map((on, i) =>
        inRect(d, Math.floor(i / CELLS_PER_DAY), i % CELLS_PER_DAY) ? d.value : on,
      ),
    );
    this.message.set(null);
  }

  // ---- Режим «Фарбувати» ----

  protected togglePaintMode(): void {
    this.paintMode.update((on) => !on);
    this.paintAction.set(null);
    this.say(this.paintMode() ? 'calendar.paint.on' : 'calendar.paint.off');
  }

  /**
   * «Зберегти» (кнопка режиму, поки він увімкнений): завершує фарбування; у `save` ще й
   * зберігає календар, якщо є зміни. У `custom` клітинки лишаються в редакторі до «Застосувати».
   */
  protected finishPainting(): void {
    this.togglePaintMode();
    if (this.mode() === 'save' && this.dirty()) void this.save();
  }

  private say(key: string): void {
    void this.announcer.announce(this.translate.instant(key), 'polite');
  }

  /** «Готово»: наступний тап знову визначить дію. */
  protected paintDone(): void {
    this.paintAction.set(null);
  }

  protected onCellClick(event: MouseEvent, index: number): void {
    // `detail === 0` — клік від Enter/пробілу; клавіатуру вже обробив `onKeydown`.
    if (!this.paintMode() || event.detail === 0 || this.lastPointer !== 'touch') return;
    if (!this.editable()[Math.floor(index / CELLS_PER_DAY)]) return;
    const action = this.paintAction() ?? this.stroke(index) ?? 'erase';
    this.paintAction.set(action);
    const value = action === 'erase' ? null : action;
    this.paintValue = value;
    this.focused.set(index);
    this.setCell(index, value);
  }

  // ---- Клавіатура ----

  protected onKeydown(event: KeyboardEvent): void {
    const i = this.focused();
    const day = Math.floor(i / CELLS_PER_DAY);
    const cell = i % CELLS_PER_DAY;
    const last = CELLS_PER_DAY - 1;
    let target: Point | null = null;
    switch (event.key) {
      case 'ArrowUp':
        target = { day, cell: Math.max(0, cell - 1) };
        break;
      case 'ArrowDown':
        target = { day, cell: Math.min(last, cell + 1) };
        break;
      case 'ArrowLeft':
        target = { day: Math.max(0, day - 1), cell };
        break;
      case 'ArrowRight':
        target = { day: Math.min(DAYS - 1, day + 1), cell };
        break;
      case 'Home':
        target = { day, cell: 0 };
        break;
      case 'End':
        target = { day, cell: last };
        break;
      case 'PageUp':
        target = { day, cell: Math.max(0, cell - PAGE_STEP) };
        break;
      case 'PageDown':
        target = { day, cell: Math.min(last, cell + PAGE_STEP) };
        break;
      case ' ':
      case 'Enter': {
        event.preventDefault();
        if (!this.paintMode()) return;
        const value = this.stroke(i);
        this.paintValue = value;
        this.setCell(i, value);
        return;
      }
      default:
        return;
    }
    event.preventDefault();
    const next = cellIndex(target.day, target.cell);
    if (event.shiftKey && this.paintMode()) this.setCell(next, this.paintValue);
    this.focusCell(next);
  }

  private setCell(index: number, value: Mark): void {
    this.updateView((cells) => cells.map((on, i) => (i === index ? value : on)));
    this.message.set(null);
  }

  private focusCell(index: number): void {
    this.focused.set(index);
    const day = Math.floor(index / CELLS_PER_DAY);
    const cell = index % CELLS_PER_DAY;
    this.host.nativeElement
      .querySelector<HTMLElement>(`button.cell[data-day="${day}"][data-cell="${cell}"]`)
      ?.focus();
  }

  // ---- Зайняті дати ----

  protected addBusy(event: MatDatepickerInputEvent<Date>, input: HTMLInputElement): void {
    const date = event.value;
    if (!date || Number.isNaN(date.getTime()) || date < this.today) return;
    const iso = toIsoDate(date);
    this.busyDates.update((list) =>
      list.includes(iso) || list.length >= MAX_BUSY_DATES ? list : [...list, iso].sort(),
    );
    input.value = '';
    this.message.set(null);
  }

  protected removeBusy(iso: string): void {
    this.busyDates.update((list) => list.filter((d) => d !== iso));
    this.message.set(null);
  }

  protected formatDate(iso: string): string {
    return new Intl.DateTimeFormat('uk-UA', {
      weekday: 'short',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    }).format(fromIsoDate(iso));
  }

  // ---- Дії ----

  protected applyTemplate(name: keyof typeof TEMPLATES): void {
    const t: { template: WeekTemplate; mark?: 'free' | 'busy'; announce: string } = TEMPLATES[name];
    this.updateView((cells) => withTemplate(cells, t.template, t.mark));
    this.message.set(null);
    this.say(t.announce);
  }

  /** «Решту — зайнято»: усі порожні клітинки. */
  protected fillBusy(): void {
    this.updateView((cells) => cells.map((m) => m ?? 'busy'));
    this.message.set(null);
    this.say('calendar.templates.restBusyDone');
  }

  protected async clearWeek(): Promise<void> {
    const ref = this.dialog.open<ConfirmDialog, ConfirmDialogData, boolean>(ConfirmDialog, {
      data: {
        title: 'calendar.clearConfirm.title',
        text: 'calendar.clearConfirm.text',
        confirm: 'calendar.clearConfirm.confirm',
        danger: true,
      },
      autoFocus: 'first-tabbable',
      restoreFocus: true,
    });
    if (!(await firstValueFrom(ref.afterClosed()))) return;
    this.updateView(() => slotsToCells([]));
    this.paintAction.set(null);
    this.message.set(null);
    void this.announcer.announce(this.translate.instant('calendar.cleared'), 'polite');
  }

  protected applyCustom(): void {
    this.changed.emit(this.value());
    this.snapshot.set(this.serialize());
    this.message.set({ kind: 'info', key: 'calendar.applied' });
  }

  protected async save(): Promise<void> {
    if (this.saving()) return;
    this.saving.set(true);
    this.message.set(null);
    try {
      const { slots, busySlots, busyDates, days } = this.value();
      const saved = await firstValueFrom(this.api.put({ slots, busySlots, busyDates, days }));
      // Сервер старої версії (оновлення триває) зайнятого чи особливих днів не зберіг: позначки
      // лишаються в редакторі.
      if (busySlots?.length && !saved.busySlots) throw new Error('busy slots not saved');
      if (days?.length && !saved.days) throw new Error('special days not saved');
      this.apply(saved);
      if (this.paintMode()) this.togglePaintMode();
      this.message.set({ kind: 'info', key: 'calendar.saved' });
      this.changed.emit(saved);
    } catch {
      this.message.set({ kind: 'error', key: 'calendar.saveError' });
    } finally {
      this.saving.set(false);
    }
  }
}
