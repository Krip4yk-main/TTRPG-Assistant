import { HttpClient } from '@angular/common/http';
import { Injectable, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { normalize, textScorer } from '../select-search/text-match';

/**
 * Місто України з офіційного кодифікатора КАТОТТГ (Мінрозвитку, редакція 07.07.2026, CC BY 4.0):
 * `n` — назва, `o` — область (без слова «область»; Київ і Севастополь — без області),
 * `c` — обласний центр (і Київ, Севастополь). Файл — `assets/data/ua-cities.json`, ~460 міст.
 */
export interface UaCity {
  n: string;
  o?: string;
  c?: 1;
}

/** Скільки знайдених міст показуємо (решту відсікає уточнення запиту). */
export const CITY_RESULTS_MAX = 30;

/** Перелік міст: вантажиться раз, коли поле міста вперше отримує фокус. */
@Injectable({ providedIn: 'root' })
export class UaCities {
  private readonly http = inject(HttpClient);
  private loading: Promise<void> | null = null;
  readonly list = signal<readonly UaCity[]>([]);

  load(): Promise<void> {
    this.loading ??= firstValueFrom(this.http.get<UaCity[]>('/assets/data/ua-cities.json'))
      .then((l) => this.list.set(l))
      .catch(() => {
        // Немає переліку — поле працює як звичайне текстове; спробуємо наступного разу.
        this.loading = null;
      });
    return this.loading;
  }
}

/** Обласні центри (Київ першим) — підказки до введення. */
export const cityCenters = (list: readonly UaCity[]): UaCity[] => list.filter((c) => c.c);

/**
 * Міста за запитом: «розумний» пошук за назвою (і областю), найкращі першими, обласні центри — вище
 * серед рівних. Порожній запит — нічого (тоді показуємо центри).
 */
export function findCities(list: readonly UaCity[], query: string): UaCity[] {
  if (!normalize(query)) return [];
  const score = textScorer(query);
  return list
    .map((c, i) => ({ c, i, s: score([c.n, c.o ? `${c.o} область` : '']) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || (b.c.c ?? 0) - (a.c.c ?? 0) || a.i - b.i)
    .slice(0, CITY_RESULTS_MAX)
    .map((x) => x.c);
}

/** Чи набране — уже точно назва міста з переліку (тоді «використати як написано» зайве). */
export const isKnownCity = (list: readonly UaCity[], text: string): boolean => {
  const t = normalize(text);
  return !!t && list.some((c) => normalize(c.n) === t);
};
