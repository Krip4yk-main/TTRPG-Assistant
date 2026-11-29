import { z } from 'zod';
import { searchFiltersSchema, type SearchFiltersInput } from './games.js';

/** Найбільше збережених фільтрів на людину; далі — 409 `SAVED_SEARCH_LIMIT`. */
export const SAVED_SEARCHES_MAX = 5;
export const SAVED_SEARCH_NAME_MAX = 60;
/** Найбільше ігор у щоденному зведенні (`search.digest`). */
export const SEARCH_DIGEST_GAMES_MAX = 10;

/** Фільтр як у пошуку, без сторінки (`cursor`, `limit`): дати й `calendar` зберігаються як є. */
export const savedFiltersSchema = searchFiltersSchema.transform((f) => {
  const filters: Omit<typeof f, 'cursor' | 'limit'> & { cursor?: string; limit?: number } = {
    ...f,
  };
  delete filters.cursor;
  delete filters.limit;
  return filters as Omit<typeof f, 'cursor' | 'limit'>;
});
export type SavedFilters = z.output<typeof savedFiltersSchema>;

const name = z.string().trim().min(1).max(SAVED_SEARCH_NAME_MAX);

/** Тіло `POST /api/me/saved-searches`. */
export const savedSearchInputSchema = z
  .object({ name, filters: savedFiltersSchema, notify: z.boolean().default(false) })
  .strict();
export type SavedSearchInput = z.input<typeof savedSearchInputSchema>;

/** Тіло `PATCH /api/me/saved-searches/:id` — лише передані поля. */
export const savedSearchPatchSchema = z
  .object({
    name: name.optional(),
    filters: savedFiltersSchema.optional(),
    notify: z.boolean().optional(),
  })
  .strict();
export type SavedSearchPatch = z.input<typeof savedSearchPatchSchema>;

export interface SavedSearchDto {
  id: number;
  name: string;
  /** `null` — збережений колись фільтр уже не проходить перевірки (лишається тільки видалити). */
  filters: SearchFiltersInput | null;
  /** Надсилати зведення нових ігор раз на день. */
  notify: boolean;
  createdAt: string;
}

/**
 * `GET /api/me/saved-searches` і відповідь кожної зміни. `discovery` — чи ввімкнено категорію
 * сповіщень «Нові ігри» (на сайті й у Telegram): `notify: true` вмикає її, якщо на сайті вона
 * вимкнена. Доки категорію вимкнено на сайті, зведення не надсилається.
 */
export interface SavedSearchesDto {
  items: SavedSearchDto[];
  max: number;
  discovery: { site: boolean; telegram: boolean };
}
