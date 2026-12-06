import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import {
  AGE_RATINGS,
  GAME_EXPERIENCE,
  GAME_FORMATS,
  GAME_KINDS,
  GAME_LANGUAGES,
  PLAY_STYLES,
  PRICE_MODES,
  SESSIONS_ESTIMATES,
  type AgeRating,
  type SearchFiltersInput,
} from '@nri/shared';
import { CatalogStore } from '../../../core/catalog/catalog.store';
import { GmFilter } from '../gm-filter/gm-filter';
import { WarningChip } from '../../../shared/warning-chip/warning-chip';
import {
  MAX_RANGE_DAYS,
  dateRangeError,
  hasActiveFilters,
  type EffectiveCalendarMode,
  type PriceMode,
  type SearchFilterState,
} from '../search-query';
import { TriSelect } from '../../../shared/forms/tri-select/tri-select';
import {
  genreOptions,
  systemOptions,
  systemsToTri,
  triToSystems,
} from '../../../shared/forms/tri-select/catalog-options';
import { CityOptions } from '../../../shared/forms/city-options/city-options';
import { MatAutocompleteModule } from '@angular/material/autocomplete';
import { NgTemplateOutlet } from '@angular/common';
import { FieldClear } from '../../../shared/forms/field-clear/field-clear';

export type { EffectiveCalendarMode };

let nextId = 0;

/**
 * Панель фільтрів пошуку. Презентаційна: віддає зміни через `changed`, стан тримає сторінка
 * (у URL). Слот `[nriCalendarExtra]` — місце для редактора календаря «для цього пошуку».
 */
/** Групи фільтрів (розділи панелі) — для «Скинути» групи. */
type FilterGroup = 'calendar' | 'game' | 'gms' | 'place' | 'dates' | 'terms' | 'warnings';

/** Типові значення групи: «Скинути» групи ставить їх. */
const GROUP_RESET: Record<FilterGroup, Partial<SearchFilterState>> = {
  calendar: { calendar: undefined, includePartial: false, includeUnmarked: undefined },
  game: {
    systemIds: [],
    excludeSystemIds: [],
    otherSystem: undefined,
    genreIds: [],
    excludeGenreIds: [],
    kind: undefined,
    sessionsEstimates: [],
    playStyles: [],
    experience: undefined,
    language: undefined,
  },
  gms: { gmPublicIds: [], excludeGmPublicIds: [] },
  place: { format: undefined, city: undefined, platform: undefined, excludePlatform: false },
  dates: { dateFrom: undefined, dateTo: undefined },
  terms: {
    priceMode: 'any',
    priceMax: undefined,
    ageRatings: [],
    hasFreeSlots: false,
    hasSafetyTools: false,
    newcomers: false,
  },
  warnings: { excludeWarningIds: [] },
};

@Component({
  selector: 'nri-search-filters',
  imports: [
    NgTemplateOutlet,
    FieldClear,
    CityOptions,
    MatAutocompleteModule,
    TriSelect,
    RouterLink,
    MatButtonModule,
    MatCheckboxModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    MatSelectModule,
    MatSlideToggleModule,
    TranslatePipe,
    GmFilter,
    WarningChip,
  ],
  templateUrl: './search-filters.html',
  styleUrl: './search-filters.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SearchFilters {
  private readonly catalogStore = inject(CatalogStore);

  readonly filters = input.required<SearchFilterState>();
  /** Календарний фільтр доступний лише з сесією. */
  readonly signedIn = input(false);
  /** Чи є в користувача дані календаря (`null` — невідомо). */
  readonly hasCalendar = input<boolean | null>(null);
  /** Чи показує пошук ігри на непозначений час (вибір людини або типове). */
  readonly unmarked = input(false);
  readonly calendarMode = input<EffectiveCalendarMode>('off');
  /** Тіло поточного пошуку: список майстрів звужується за рештою фільтрів. */
  readonly request = input<SearchFiltersInput | null>(null);

  readonly changed = output<Partial<SearchFilterState>>();
  readonly resetAll = output<void>();
  /** Вибрані майстри, яких більше не можна вибрати. */
  readonly gmsVanished = output<string[]>();
  /** Повернутися від календаря «для цього пошуку» до збереженого. */
  readonly customCleared = output<void>();
  /** Обрано «Змінити для цього пошуку» — сторінка відкриває редактор календаря. */
  readonly customRequested = output<void>();

  protected readonly uid = `nri-filters-${nextId++}`;
  protected readonly expanded = signal(false);

  protected readonly formats = GAME_FORMATS;
  protected readonly kinds = GAME_KINDS;
  protected readonly experiences = GAME_EXPERIENCE.filter((e) => e !== 'any');
  protected readonly languages = GAME_LANGUAGES;
  protected readonly estimates = SESSIONS_ESTIMATES;
  protected readonly playStyles = PLAY_STYLES;
  protected readonly priceModes = PRICE_MODES;
  protected readonly ageRatings = AGE_RATINGS;
  protected readonly maxRangeDays = MAX_RANGE_DAYS;

  protected readonly catalog = this.catalogStore.catalog;
  private readonly translate = inject(TranslateService);
  /** Системи для списку з трьома станами + «Інша система» внизу. */
  protected readonly systemChoices = computed(() =>
    systemOptions(
      this.catalog()?.systems ?? [],
      this.translate.instant('search.filters.otherSystem') as string,
    ),
  );
  protected readonly genreChoices = computed(() =>
    genreOptions(
      this.catalog()?.genres ?? [],
      (slug) => this.translate.instant(`genres.${slug}`) as string,
    ),
  );
  protected readonly systemsTri = computed(() => {
    const f = this.filters();
    return systemsToTri(f.systemIds, f.excludeSystemIds, f.otherSystem);
  });
  protected readonly triToSystems = triToSystems;
  protected readonly dateError = computed(() => dateRangeError(this.filters()));
  protected readonly active = computed(() => hasActiveFilters(this.filters()));
  /** Кількість заданих груп фільтрів — для кнопки «Фільтри» на вузькому екрані. */
  protected readonly activeCount = computed(() => {
    const f = this.filters();
    return [
      f.systemIds.length || f.excludeSystemIds.length || f.otherSystem,
      f.genreIds.length || f.excludeGenreIds.length,
      f.format,
      f.city,
      f.kind,
      f.sessionsEstimates.length,
      f.playStyles.length,
      f.dateFrom || f.dateTo,
      f.priceMode !== 'any',
      f.ageRatings.length,
      f.experience,
      f.platform,
      f.language,
      f.hasFreeSlots,
      f.hasSafetyTools,
      f.newcomers,
      f.excludeWarningIds.length,
      f.gmPublicIds.length || f.excludeGmPublicIds.length,
    ].filter(Boolean).length;
  });

  protected patch(p: Partial<SearchFilterState>): void {
    this.changed.emit(p);
  }

  /** Чи задано щось у групі (тоді в її заголовку — «Скинути»). */
  protected groupActive(group: FilterGroup): boolean {
    const f = this.filters();
    if (group === 'calendar') {
      return (
        f.calendar !== undefined ||
        f.includePartial ||
        f.includeUnmarked !== undefined ||
        this.calendarMode() === 'custom'
      );
    }
    const reset = GROUP_RESET[group];
    return (Object.keys(reset) as (keyof SearchFilterState)[]).some(
      (k) => JSON.stringify(f[k] ?? null) !== JSON.stringify(reset[k] ?? null),
    );
  }

  /** Скинути групу фільтрів (решта лишаються). */
  protected resetGroup(group: FilterGroup): void {
    if (group === 'calendar' && this.calendarMode() === 'custom') this.customCleared.emit();
    this.patch(GROUP_RESET[group]);
  }

  /** Значення `<input>`; порожнє → фільтр не задано. */
  protected value(event: Event): string | undefined {
    const v = (event.target as HTMLInputElement).value.trim();
    return v === '' ? undefined : v;
  }

  /** Вибір у `mat-select` (порожній рядок — «будь-який» → фільтр не задано). */
  protected onPick<K extends keyof SearchFilterState>(key: K, value: string): void {
    this.patch({ [key]: value === '' ? undefined : value } as Partial<SearchFilterState>);
  }

  protected onSelect<K extends keyof SearchFilterState>(key: K, event: Event): void {
    this.patch({ [key]: this.value(event) } as Partial<SearchFilterState>);
  }

  /** «До, грн» є лише в режимі «Лише платні»: інший режим прибирає й межу ціни. */
  protected onPriceMode(mode: PriceMode): void {
    this.patch(mode === 'paid' ? { priceMode: mode } : { priceMode: mode, priceMax: undefined });
  }

  protected onPriceMax(event: Event): void {
    const v = this.value(event);
    const n = v === undefined ? NaN : Number(v);
    this.patch({
      priceMax: Number.isInteger(n) && n >= 0 && n <= 100_000 ? n : undefined,
    });
  }

  protected onCalendar(v: string): void {
    if (v === 'custom') this.customRequested.emit();
    else this.patch({ calendar: v === 'mine' ? 'mine' : 'off' });
  }

  protected toggleAge(rating: AgeRating, checked: boolean): void {
    const cur = this.filters().ageRatings;
    this.patch({
      ageRatings: checked ? [...cur, rating] : cur.filter((r) => r !== rating),
    });
  }

  protected toggleWarning(id: number): void {
    const cur = this.filters().excludeWarningIds;
    this.patch({
      excludeWarningIds: cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id],
    });
  }
}
