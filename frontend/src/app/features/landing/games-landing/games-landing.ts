import { DOCUMENT } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  inject,
  input,
  signal,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { convertToParamMap, type Params, RouterLink } from '@angular/router';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import {
  LANDING_CITIES,
  LANDING_FIXED,
  landingCity,
  type LandingFixed,
  type RestrictedGameDto,
  type SearchFiltersInput,
  type SearchGameCardDto,
} from '@nri/shared';
import { firstValueFrom } from 'rxjs';
import { AuthStore } from '../../../core/auth/auth.store';
import { CatalogStore } from '../../../core/catalog/catalog.store';
import { GamesApi } from '../../../core/games/games.api';
import { gamesListLd, putJsonLd } from '../../../core/seo/json-ld';
import { SeoService } from '../../../core/seo/seo.service';
import { NotFound } from '../../not-found/not-found';
import { GameCard } from '../../search/game-card/game-card';
import {
  parseSearchParams,
  type SearchFilterState,
  toSearchParams,
} from '../../search/search-query';

/** Вид добірки: три сталі, за системою чи за містом (`slug` — з адреси). */
export type LandingKind = LandingFixed | 'system' | 'city';

/** Скільки ігор показує добірка; решта — у пошуку з тим самим фільтром. */
export const LANDING_LIMIT = 12;

/** Що показує добірка: ключ текстів, параметри для них, фільтр пошуку й посилання на пошук. */
interface Landing {
  key: LandingKind;
  params: Record<string, string>;
  filters: SearchFiltersInput;
  query: Params;
}

/** Фільтр пошуку → query-параметри сторінки `/games` (без типових значень). */
function searchQuery(patch: Partial<SearchFilterState>): Params {
  const state = { ...parseSearchParams(convertToParamMap({})), ...patch };
  return Object.fromEntries(
    Object.entries(toSearchParams(state)).filter(([, v]) => v !== null && v !== undefined),
  );
}

/**
 * Сторінка-добірка ігор для пошуковиків і для посилань у соцмережах (план кампанії, п. 18):
 * заголовок і короткий текст, до 12 найближчих ігор за одним фільтром, посилання на повний пошук
 * з тим самим фільтром і на інші добірки. Порожньо — куди піти далі, а не «Нічого не знайдено».
 * Невідома система чи місто — сторінка 404 (без індексації).
 */
@Component({
  selector: 'nri-games-landing',
  imports: [RouterLink, MatButtonModule, MatIconModule, TranslatePipe, GameCard, NotFound],
  templateUrl: './games-landing.html',
  styleUrl: './games-landing.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class GamesLanding {
  /** З `data.landing` маршруту. */
  readonly landing = input.required<LandingKind>();
  /** З параметра `:slug` (система чи місто). */
  readonly slug = input<string>();

  private readonly api = inject(GamesApi);
  private readonly catalog = inject(CatalogStore);
  private readonly seo = inject(SeoService);
  private readonly translate = inject(TranslateService);
  private readonly auth = inject(AuthStore);

  protected readonly signedIn = this.auth.isAuthenticated;
  protected readonly fixed = LANDING_FIXED;
  protected readonly cities = LANDING_CITIES;
  protected readonly systems = computed(() => this.catalog.catalog()?.systems ?? []);

  /** `undefined` — ще вантажимо каталог; `null` — такої системи чи міста немає. */
  protected readonly spec = computed<Landing | null | undefined>((): Landing | null | undefined => {
    const kind = this.landing();
    const slug = this.slug() ?? '';
    switch (kind) {
      case 'online':
        return {
          key: kind,
          params: {},
          filters: { format: 'online' },
          query: searchQuery({ format: 'online' }),
        };
      case 'newcomers':
        return {
          key: kind,
          params: {},
          filters: { newcomers: true },
          query: searchQuery({ newcomers: true }),
        };
      case 'oneshots':
        return {
          key: kind,
          params: {},
          filters: { kind: 'oneshot' },
          query: searchQuery({ kind: 'oneshot' }),
        };
      case 'city': {
        const c = landingCity(slug);
        if (!c) return null;
        return {
          key: kind,
          params: { name: c.name, where: c.where },
          filters: { format: 'offline', city: c.name },
          query: searchQuery({ format: 'offline', city: c.name }),
        };
      }
      case 'system': {
        const catalog = this.catalog.catalog();
        if (!catalog) return undefined;
        const s = catalog.systems.find((x) => x.slug === slug);
        if (!s) return null;
        return {
          key: kind,
          params: { name: s.name },
          filters: { systemIds: [s.id] },
          query: searchQuery({ systemIds: [s.id] }),
        };
      }
    }
  });

  protected readonly status = signal<'loading' | 'ready' | 'error'>('loading');
  protected readonly items = signal<(SearchGameCardDto | RestrictedGameDto)[]>([]);
  /** У пошуку є ще ігри за цим фільтром. */
  protected readonly more = signal(false);
  private seq = 0;
  private readonly doc = inject(DOCUMENT);
  private removeListLd: (() => void) | null = null;

  constructor() {
    inject(DestroyRef).onDestroy(() => this.removeListLd?.());
    void this.catalog.load();
    effect(() => {
      const spec = this.spec();
      if (spec === undefined) return;
      if (spec === null) {
        this.seo.set({ titleKey: 'titles.notFound', noindex: true });
        return;
      }
      const t = (k: string) =>
        this.translate.instant(`collections.${spec.key}.${k}`, spec.params) as string;
      this.seo.set({ title: t('title'), description: t('description') });
      void this.load(spec);
    });
  }

  protected async load(spec: Landing): Promise<void> {
    const seq = ++this.seq;
    this.status.set('loading');
    // Розмітка попередньої добірки не лишається на новій сторінці (і коли запит не вдасться).
    this.dropListLd();
    try {
      const res = await firstValueFrom(
        this.api.search({ ...spec.filters, sort: 'soonest', limit: LANDING_LIMIT }),
      );
      if (seq !== this.seq) return;
      this.items.set(res.items);
      // Список ігор добірки для пошуковиків (schema.org ItemList).
      this.dropListLd();
      this.removeListLd = res.items.length
        ? putJsonLd(
            this.doc,
            'nri-collection-ld',
            gamesListLd(
              this.translate.instant(`collections.${spec.key}.title`, spec.params) as string,
              res.items.map((g) => g.id),
              this.doc.location.origin,
            ),
          )
        : null;
      this.more.set(res.nextCursor !== null);
      this.status.set('ready');
    } catch {
      if (seq === this.seq) this.status.set('error');
    }
  }

  private dropListLd(): void {
    this.removeListLd?.();
    this.removeListLd = null;
  }

  protected retry(): void {
    const spec = this.spec();
    if (spec) void this.load(spec);
  }
}
