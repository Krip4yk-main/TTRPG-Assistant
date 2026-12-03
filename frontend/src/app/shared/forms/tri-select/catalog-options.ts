import type { CatalogGenreDto, CatalogSystemDto, SearchOtherSystem } from '@nri/shared';
import { systemSearchText } from '../select-search/text-match';
import type { TriSelectOption, TriSelectValue } from './tri-select';

/** Значення «Інша система» (не з каталогу) у списку систем. */
export const OTHER_SYSTEM = 'other' as const;
export type SystemChoice = number | typeof OTHER_SYSTEM;

/** Системи каталогу (з кодами й іншими назвами для пошуку) і, за бажання, «Інша система» внизу. */
export function systemOptions(
  systems: readonly CatalogSystemDto[],
  otherLabel?: string,
): TriSelectOption<SystemChoice>[] {
  const list: TriSelectOption<SystemChoice>[] = systems.map((s) => ({
    value: s.id,
    label: s.name,
    search: s.slug ? systemSearchText(s.slug) : undefined,
  }));
  if (otherLabel) list.push({ value: OTHER_SYSTEM, label: otherLabel, divider: true });
  return list;
}

/** Жанри з уже перекладеними назвами. */
export function genreOptions(
  genres: readonly CatalogGenreDto[],
  label: (slug: string) => string,
): TriSelectOption<number>[] {
  return genres.map((g) => ({ value: g.id, label: label(g.slug) }));
}

/** Фільтри систем → стани списку («Інша система» — окремим полем `otherSystem`). */
export function systemsToTri(
  systemIds: readonly number[],
  excludeSystemIds: readonly number[],
  otherSystem?: SearchOtherSystem,
): TriSelectValue<SystemChoice> {
  return {
    included: [...systemIds, ...(otherSystem === 'only' ? [OTHER_SYSTEM] : [])],
    excluded: [...excludeSystemIds, ...(otherSystem === 'exclude' ? [OTHER_SYSTEM] : [])],
  };
}

/** Стани списку → фільтри систем. */
export function triToSystems(v: TriSelectValue<SystemChoice>): {
  systemIds: number[];
  excludeSystemIds: number[];
  otherSystem: SearchOtherSystem | undefined;
} {
  const ids = (xs: SystemChoice[]) => xs.filter((x): x is number => typeof x === 'number');
  return {
    systemIds: ids(v.included),
    excludeSystemIds: ids(v.excluded),
    otherSystem: v.included.includes(OTHER_SYSTEM)
      ? 'only'
      : v.excluded.includes(OTHER_SYSTEM)
        ? 'exclude'
        : undefined,
  };
}
