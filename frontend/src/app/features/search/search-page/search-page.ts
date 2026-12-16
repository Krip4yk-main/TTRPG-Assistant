import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  type ElementRef,
  afterNextRender,
  computed,
  effect,
  inject,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { HttpErrorResponse } from '@angular/common/http';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { TranslatePipe } from '@ngx-translate/core';
import {
  SEARCH_SORTS,
  type AvailabilityDto,
  type RestrictedGameDto,
  type SearchFiltersInput,
  type SearchGameCardDto,
  type SearchResultDto,
  type SearchSort,
} from '@nri/shared';
import { firstValueFrom, type Subscription } from 'rxjs';
import { isUnknownField, toApiError } from '../../../core/api/api-error';
import { AuthStore } from '../../../core/auth/auth.store';
import { returnToParams } from '../../../core/auth/return-to';
import { AvailabilityApi } from '../../../core/availability/availability.api';
import { CatalogStore } from '../../../core/catalog/catalog.store';
import { GamesApi } from '../../../core/games/games.api';
import { viewerTimeZone } from '../../../core/i18n/dates';
import { AvailabilityEditor } from '../../calendar/availability-editor/availability-editor';
import { Slot } from '../../../theming/slot';
import { GameCard } from '../game-card/game-card';
import { ClubFilter } from '../club-filter/club-filter';
import { FitViewport } from './fit-viewport.directive';
import type {
  SavedSearchesDialog,
  SavedSearchesDialogData,
} from '../saved-searches-dialog/saved-searches-dialog';
import { SearchFilters, type EffectiveCalendarMode } from '../search-filters/search-filters';
import {
  EMPTY_FILTERS,
  dateRangeError,
  fromSearchRequest,
  hasActiveFilters,
  parseSearchParams,
  defaultUnmarked,
  hasCalendarData,
  resolveCalendarMode,
  toSearchParams,
  toSearchRequest,
  type CalendarRequest,
  type SearchFilterState,
  type UrlCalendarMode,
} from '../search-query';
import { PartnerGames } from '../partner-games/partner-games';
import { SponsorBlock } from '../sponsor-block/sponsor-block';

type SearchItem = SearchGameCardDto | RestrictedGameDto;

/**
 * Скільки порожніх сторінок з курсором довантажувати автоматично, перш ніж показати
 * «Показати ще» (бекенд може віддати порожню сторінку, якщо перегляд обмежено).
 */
const MAX_AUTO_CONTINUE = 2;
/** Скільки результатів показати перед блоком ігор партнерів — перша сторінка пошуку (типовий `limit`). */
const PARTNER_GAMES_AFTER = 20;

/** Відповідь 400 на застарілий/недійсний курсор (бекенд може скинути ключ шифрування). */
function isInvalidCursor(err: unknown): boolean {
  if (!(err instanceof HttpErrorResponse) || err.status !== 400) return false;
  const e = (err.error as { error?: { code?: unknown; details?: { reason?: unknown } } } | null)
    ?.error;
  return e?.code === 'INVALID_CURSOR' || e?.details?.reason === 'INVALID_CURSOR';
}

/**
 * Пошук ігор (вид гравця, також для гостей). Фільтри живуть у query-параметрах URL;
 * будь-яка зміна фільтра перезапускає пошук з першої сторінки. Календар «для цього
 * пошуку» (`useCustomCalendar`) лише в пам'яті — збережений календар не змінюється.
 */
/** Сховище браузера: останній вибір «Фільтр за календарем» (`off` чи `mine`). */
export const LAST_CALENDAR_KEY = 'nri.search.calendar';

export function readLastCalendar(): UrlCalendarMode | undefined {
  try {
    const v = localStorage.getItem(LAST_CALENDAR_KEY);
    return v === 'off' || v === 'mine' ? v : undefined;
  } catch {
    return undefined;
  }
}

function writeLastCalendar(value: UrlCalendarMode | undefined): void {
  try {
    if (value) localStorage.setItem(LAST_CALENDAR_KEY, value);
    else localStorage.removeItem(LAST_CALENDAR_KEY);
  } catch {
    // Сховище недоступне — щоразу типовий вибір.
  }
}

/** Один оберт значка «Оновити», мс (як `animation-duration` у search-page.less). */
export const SPIN_MS = 800;

@Component({
  selector: 'nri-search-page',
  imports: [
    ClubFilter,
    SponsorBlock,
    PartnerGames,
    FitViewport,
    MatButtonModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    MatSelectModule,
    RouterLink,
    TranslatePipe,
    AvailabilityEditor,
    GameCard,
    SearchFilters,
    Slot,
  ],
  templateUrl: './search-page.html',
  styleUrl: './search-page.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SearchPage {
  private readonly api = inject(GamesApi);
  private readonly availabilityApi = inject(AvailabilityApi);
  private readonly auth = inject(AuthStore);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly dialog = inject(MatDialog);

  private readonly params = toSignal(this.route.queryParamMap, {
    initialValue: this.route.snapshot.queryParamMap,
  });
  readonly filters = computed(() => parseSearchParams(this.params()), {
    equal: (a, b) => JSON.stringify(a) === JSON.stringify(b),
  });

  protected readonly signedIn = this.auth.isAuthenticated;
  private readonly userId = computed(() => this.auth.me()?.id);
  /** Чи є в користувача дані календаря; `null` — ще не відомо (або гість). */
  protected readonly hasCalendar = signal<boolean | null>(null);
  /** Збережений календар користувача (`null` — ще не відомо, гість або помилка). */
  private readonly savedCalendar = signal<AvailabilityDto | null>(null);
  /** Календар «для цього пошуку»: лише в пам'яті, не в URL і не на сервері. */
  private readonly customCalendar = signal<AvailabilityDto | null>(null);
  /** З чого почати редактор «для цього пошуку» (копія збереженого або порожній). */
  protected readonly customStart = signal<AvailabilityDto | null>(null);
  /** Дійсне значення перемикача «Показувати й непозначений час». */
  protected readonly unmarked = computed(() => {
    const saved = this.savedCalendar();
    const custom = this.customCalendar();
    const used = custom ? { ...custom, imported: saved?.imported } : saved;
    return this.filters().includeUnmarked ?? (used ? defaultUnmarked(used) : false);
  });
  protected readonly customActive = computed(() => this.customCalendar() !== null);

  /** Останній вибір «Фільтр за календарем» у цьому браузері — коли в адресі його немає. */
  private readonly lastCalendar = signal<UrlCalendarMode | undefined>(readLastCalendar());

  protected readonly calendarMode = computed<EffectiveCalendarMode>(() =>
    resolveCalendarMode({
      signedIn: this.auth.isAuthenticated(),
      custom: this.customCalendar() !== null,
      chosen: this.filters().calendar ?? this.lastCalendar(),
      hasCalendar: this.hasCalendar(),
    }),
  );

  /** Тіло запиту без курсора; `null` — ще визначається режим календаря. */
  protected readonly request = computed<SearchFiltersInput | null>(
    () => {
      const mode = this.calendarMode();
      if (mode === null) return null;
      const custom = this.customCalendar();
      const calendar: CalendarRequest =
        mode === 'custom' && custom
          ? { mode, availability: custom }
          : { mode: mode === 'mine' ? 'mine' : 'off' };
      return toSearchRequest(this.filters(), calendar, viewerTimeZone(this.auth.me()));
    },
    { equal: (a, b) => JSON.stringify(a) === JSON.stringify(b) },
  );

  protected readonly items = signal<SearchItem[]>([]);
  /** Перша сторінка результатів; після неї — блок ігор партнерів, далі решта. */
  protected readonly firstItems = computed(() => this.items().slice(0, PARTNER_GAMES_AFTER));
  protected readonly restItems = computed(() => this.items().slice(PARTNER_GAMES_AFTER));
  protected readonly nextCursor = signal<string | null>(null);
  /**
   * `refreshing` — нові фільтри, а попередні результати ще на місці: список не зникає на час
   * запиту, тож сторінка не блимає й не стрибає; що йде пошук — показує значок «Оновити».
   */
  protected readonly status = signal<
    'loading' | 'refreshing' | 'loadingMore' | 'idle' | 'error' | 'errorMore'
  >('loading');
  /** Сервер старої версії ще не знає фільтра за майстрами. */
  protected readonly gmsUnsupported = signal(false);
  /**
   * Пошук не вдався, бо немає зв'язку (статус 0: офлайн, обрив); інакше відповів сервер —
   * тоді «Перевірте з'єднання» вводило б в оману.
   */
  protected readonly offline = signal(false);
  /** Скільки вибраних майстрів прибрано з фільтра; `all` — більше нікого не вибрано. */
  protected readonly gmsGone = signal<{ count: number; all: boolean } | null>(null);
  /** Автодовантаження порожніх сторінок вичерпано — чекаємо на «Показати ще». */
  protected readonly paused = signal(false);
  protected readonly sorts = SEARCH_SORTS;
  /** Іде пошук за фільтрами (перший чи після зміни) — не довантаження «ще». */
  protected readonly busy = computed(
    () => this.status() === 'loading' || this.status() === 'refreshing',
  );
  /**
   * Значок «Оновити» крутиться, поки `busy`, і завжди докручує почате коло: швидка відповідь не
   * дає «смикання» (`SPIN_MS` — один оберт, як у стилях).
   */
  protected readonly spinning = signal(false);
  private spinSince = 0;
  private spinTimer: ReturnType<typeof setTimeout> | undefined;
  protected readonly anyFilters = computed(() => hasActiveFilters(this.filters()));

  private readonly sentinel = viewChild<ElementRef<HTMLElement>>('sentinel');
  private observer: IntersectionObserver | null = null;
  private sub: Subscription | null = null;
  private base: SearchFiltersInput | null = null;
  /** Тіло поточного пошуку — для блоку чужих ігор (План 93). */
  protected readonly searchBase = signal<SearchFiltersInput | null>(null);
  private emptyStreak = 0;

  constructor() {
    void inject(CatalogStore).load();

    // Збережений календар — лише для залогіненого; помилка = «даних немає».
    // Відстежуємо лише id: оновлення профілю (той самий користувач) не перезапитує календар.
    effect((onCleanup) => {
      const userId = this.userId();
      untracked(() => {
        this.hasCalendar.set(null);
        this.savedCalendar.set(null);
        this.useCustomCalendar(null);
      });
      if (userId === undefined) return;
      const sub = this.availabilityApi.get().subscribe({
        next: (a) => {
          this.savedCalendar.set(a);
          this.hasCalendar.set(hasCalendarData(a));
        },
        error: () => this.hasCalendar.set(false),
      });
      onCleanup(() => sub.unsubscribe());
    });

    effect(() => {
      const req = this.request();
      if (req) untracked(() => this.restart(req));
    });

    effect(() => {
      const busy = this.busy();
      untracked(() => this.updateSpin(busy));
    });

    afterNextRender(() => this.observeSentinel());
    inject(DestroyRef).onDestroy(() => {
      clearTimeout(this.spinTimer);
      this.sub?.unsubscribe();
      this.observer?.disconnect();
    });
  }

  /**
   * Пошук за календарем «лише для цього пошуку» (не зберігається, не потрапляє в URL).
   * `null` — повернутися до збереженого календаря. Точка підключення редактора (Task 12).
   */
  useCustomCalendar(availability: AvailabilityDto | null): void {
    this.customCalendar.set(availability);
    // Редактор стартує з першого застосованого календаря; подальші «Застосувати» його не скидають.
    if (!availability) this.customStart.set(null);
    else if (!this.customStart()) this.customStart.set(availability);
  }

  /** «Змінити для цього пошуку»: редактор стартує з копії збереженого календаря. */
  protected openCustomCalendar(): void {
    const saved = this.savedCalendar();
    const start: AvailabilityDto = {
      timezone: saved?.timezone ?? viewerTimeZone(this.auth.me()),
      slots: saved?.slots ?? [],
      busySlots: saved?.busySlots ?? [],
      busyDates: saved?.busyDates ?? [],
    };
    this.customStart.set(start);
    this.customCalendar.set(start);
  }

  /** Запам'ятати вибір «Фільтр за календарем» (`undefined` — скинуто до типового). */
  private rememberCalendar(value: UrlCalendarMode | undefined): void {
    this.lastCalendar.set(value);
    writeLastCalendar(value);
  }

  /** «Скинути»: назад до збереженого календаря (`mine`), навіть якщо в URL було `cal=off`. */
  protected resetCustomCalendar(): void {
    this.rememberCalendar(undefined);
    if (this.filters().calendar !== 'off') {
      this.useCustomCalendar(null);
      return;
    }
    // Спершу прибираємо `cal=off` з URL, потім календар — один перезапуск пошуку, а не два.
    void this.navigate({ ...this.filters(), calendar: undefined }).then(() =>
      this.useCustomCalendar(null),
    );
  }

  /** Вибраних більше не можна вибрати: прибираємо з фільтра й кажемо про це. */
  protected onGmsVanished(ids: string[]): void {
    const gmPublicIds = this.filters().gmPublicIds.filter((id) => !ids.includes(id));
    const excludeGmPublicIds = this.filters().excludeGmPublicIds.filter((id) => !ids.includes(id));
    const count = this.filters().gmPublicIds.length - gmPublicIds.length;
    // Виключений майстер, якого вже немає, — тихо прибираємо: на видачу це не впливає.
    if (!count) {
      if (excludeGmPublicIds.length !== this.filters().excludeGmPublicIds.length) {
        void this.navigate({ ...this.filters(), excludeGmPublicIds });
      }
      return;
    }
    this.gmsGone.set({ count, all: gmPublicIds.length === 0 });
    void this.navigate({ ...this.filters(), gmPublicIds, excludeGmPublicIds });
  }

  /** Прибрати фільтр «Ігри клубу» (План 84). */
  protected clearClub(): void {
    void this.navigate({ ...this.filters(), clubId: undefined });
  }

  protected onFiltersChanged(patch: Partial<SearchFilterState>): void {
    this.gmsGone.set(null);
    if ('calendar' in patch) {
      this.customCalendar.set(null);
      this.rememberCalendar(patch.calendar);
    }
    void this.navigate({ ...this.filters(), ...patch });
  }

  protected onReset(): void {
    this.gmsGone.set(null);
    const f = this.filters();
    void this.navigate({
      ...EMPTY_FILTERS,
      sort: f.sort,
      calendar: f.calendar,
      includePartial: f.includePartial,
      includeUnmarked: f.includeUnmarked,
    });
  }

  protected onSort(sort: SearchSort): void {
    void this.navigate({ ...this.filters(), sort });
  }

  /** Вхід гостя з поверненням до цього ж пошуку, а не до «Моїх ігор» майстра. */
  protected readonly loginParams = computed(() => {
    this.params();
    const url = this.router.parseUrl(this.router.url);
    url.queryParams = { ...url.queryParams, view: 'player' };
    return returnToParams(this.router.serializeUrl(url));
  });
  /** Гість із порожнього пошуку: після входу — одразу до запиту «Шукаю гру». */
  protected readonly lookingLoginParams = returnToParams('/looking');
  /** Чанк діалогу вантажиться або діалог відкрито — друге натискання не діє. */
  private savedOpening = false;
  protected readonly savedFailed = signal(false);

  /** Окремо, щоб тест міг підмінити завантаження чанка. */
  protected loadSavedDialog() {
    return import('../saved-searches-dialog/saved-searches-dialog');
  }

  /** «Зберегти фільтр» / «Збережені фільтри»; вибраний у діалозі фільтр застосовується. */
  protected async openSaved(focus: SavedSearchesDialogData['focus']): Promise<void> {
    if (this.savedOpening) return;
    this.savedOpening = true;
    this.savedFailed.set(false);
    try {
      const { SavedSearchesDialog: dialog } = await this.loadSavedDialog();
      const ref = this.dialog.open<
        SavedSearchesDialog,
        SavedSearchesDialogData,
        SearchFiltersInput
      >(dialog, {
        data: {
          focus,
          current: this.request(),
          invalidDates: dateRangeError(this.filters()) !== null,
        },
        autoFocus: 'dialog',
        restoreFocus: true,
        width: '560px',
        maxWidth: 'calc(100vw - 32px)',
      });
      const chosen = await firstValueFrom(ref.afterClosed());
      if (chosen) await this.applySaved(chosen);
    } catch {
      this.savedFailed.set(true);
    } finally {
      this.savedOpening = false;
    }
  }

  /** Збережений фільтр цілком замінює поточний; його власний календар — лише в пам'яті. */
  private async applySaved(saved: SearchFiltersInput): Promise<void> {
    this.gmsGone.set(null);
    const { filters, customCalendar } = fromSearchRequest(saved, viewerTimeZone(this.auth.me()));
    // `null` — та сама адреса (фільтри вже застосовано), `false` — перехід скасовано.
    if ((await this.navigate(filters)) === false) return;
    this.customStart.set(customCalendar);
    this.customCalendar.set(customCalendar);
  }

  private navigate(f: SearchFilterState): Promise<boolean> {
    return this.router.navigate([], {
      relativeTo: this.route,
      queryParams: toSearchParams(f),
      // Фільтри задають усі свої параметри; `view` гостя лишається до входу.
      queryParamsHandling: 'merge',
      replaceUrl: true,
    });
  }

  /** «Оновити»: той самий пошук з першої сторінки (показане лишається до відповіді). */
  protected refresh(): void {
    if (this.base) this.restart(this.base);
  }

  private updateSpin(busy: boolean): void {
    clearTimeout(this.spinTimer);
    if (busy) {
      if (!this.spinning()) this.spinSince = performance.now();
      this.spinning.set(true);
      return;
    }
    if (!this.spinning()) return;
    const left = SPIN_MS - ((performance.now() - this.spinSince) % SPIN_MS);
    this.spinTimer = setTimeout(() => this.spinning.set(false), left);
  }

  protected retry(): void {
    if (this.status() === 'errorMore') this.fetch(this.nextCursor());
    else if (this.base) this.restart(this.base);
  }

  protected loadMore(): void {
    const cursor = this.nextCursor();
    if (!cursor || this.status() !== 'idle') return;
    this.paused.set(false);
    this.emptyStreak = 0;
    this.fetch(cursor);
  }

  private restart(base: SearchFiltersInput, keepItems = false): void {
    this.base = base;
    this.searchBase.set(base);
    this.emptyStreak = 0;
    this.paused.set(false);
    // Попередні результати лишаються до відповіді (`refreshing`); курсор — уже не їхній.
    if (!keepItems) this.nextCursor.set(null);
    this.fetch(null, true);
  }

  private fetch(cursor: string | null, replace = false): void {
    const base = this.base;
    if (!base) return;
    this.sub?.unsubscribe();
    this.status.set(
      !replace ? 'loadingMore' : this.items().length === 0 ? 'loading' : 'refreshing',
    );
    this.sub = this.api.search(cursor ? { ...base, cursor } : base).subscribe({
      next: (res) => this.onPage(res, replace),
      error: (err: unknown) => {
        // Курсор протух — тихо починаємо з першої сторінки, не ховаючи вже показане.
        if (cursor && isInvalidCursor(err)) this.restart(base, true);
        else {
          this.gmsUnsupported.set(isUnknownField(toApiError(err), 'gmPublicIds'));
          this.offline.set(err instanceof HttpErrorResponse && err.status === 0);
          // Нові фільтри не вдались — старі результати вже не відповідають запиту.
          if (!cursor) this.items.set([]);
          this.status.set(cursor ? 'errorMore' : 'error');
        }
      },
    });
  }

  private onPage(res: SearchResultDto, replace: boolean): void {
    if (replace) {
      this.items.set(res.items);
    } else {
      const seen = new Set(this.items().map((g) => g.id));
      const fresh = res.items.filter((g) => !seen.has(g.id));
      this.items.update((list) => [...list, ...fresh]);
    }
    this.nextCursor.set(res.nextCursor);
    this.status.set('idle');
    if (!res.nextCursor) return;
    if (res.items.length === 0) {
      // Порожня сторінка з курсором — «продовжуйте», а не «нічого не знайдено».
      if (this.emptyStreak++ < MAX_AUTO_CONTINUE) {
        this.fetch(res.nextCursor);
        return;
      }
      this.paused.set(true);
      return;
    }
    this.emptyStreak = 0;
    this.recheckSentinel();
  }

  /** Нескінченна прокрутка: коли «маяк» під списком видно — довантажуємо. */
  private observeSentinel(): void {
    if (typeof IntersectionObserver === 'undefined') return;
    this.observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting) && !this.paused()) this.loadMore();
      },
      { rootMargin: '400px 0px' },
    );
    this.recheckSentinel();
  }

  /** Перепідписка змушує observer заново повідомити, чи «маяк» ще видно. */
  private recheckSentinel(): void {
    const el = this.sentinel()?.nativeElement;
    if (!this.observer || !el) return;
    this.observer.unobserve(el);
    this.observer.observe(el);
  }
}
