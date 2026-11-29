import { InjectionToken } from '@angular/core';
import { DEFAULT_THEME, type ThemeId } from '@nri/shared';
import type common from './i18n/tour.uk.json';

/** Спільні (нейтральні) тексти навчання. */
export type TourTexts = typeof common;
type DeepPartial<T> = { [K in keyof T]?: T[K] extends string ? string : DeepPartial<T[K]> };
/**
 * Голос дизайну поверх спільних текстів: ім'я провідника (`guide`), фрази (`lead` — репліка над
 * суттю), за потреби й сама суть. Ключі й підстановки `{{…}}` — лише ті самі, що в спільних
 * текстах (перевіряє `tour-guard.spec.ts`); кнопок (`ui`) голос не міняє.
 */
export type TourVoice = DeepPartial<Omit<TourTexts, 'ui'>>;

/** Звідки брати тексти: окремі ліниві чанки, не в `uk.json` і не в початковому бандлі. */
export interface TourTextSource {
  common: () => Promise<TourTexts>;
  voices: Partial<Record<ThemeId, () => Promise<TourVoice>>>;
}

/**
 * Голоси дизайнів: у кожного свій провідник і репліки (`i18n/voices/<дизайн>.uk.json`), суть кроків
 * спільна. Новий голос — файл і рядок тут; повноту й довжину перевіряє `tour-guard.spec.ts`.
 */
export const TOUR_TEXT_SOURCE = new InjectionToken<TourTextSource>('TOUR_TEXT_SOURCE', {
  providedIn: 'root',
  factory: () => ({
    common: () => import('./i18n/tour.uk.json').then((m) => m.default),
    voices: {
      'quest-board': () => import('./i18n/voices/quest-board.uk.json').then((m) => m.default),
      'neon-signs': () => import('./i18n/voices/neon-signs.uk.json').then((m) => m.default),
      'holo-market': () => import('./i18n/voices/holo-market.uk.json').then((m) => m.default),
      'night-city': () => import('./i18n/voices/night-city.uk.json').then((m) => m.default),
      dungeon: () => import('./i18n/voices/dungeon.uk.json').then((m) => m.default),
      'gothic-gloom': () => import('./i18n/voices/gothic-gloom.uk.json').then((m) => m.default),
      magicpunk: () => import('./i18n/voices/magicpunk.uk.json').then((m) => m.default),
      'brass-steam': () => import('./i18n/voices/brass-steam.uk.json').then((m) => m.default),
      'solar-garden': () => import('./i18n/voices/solar-garden.uk.json').then((m) => m.default),
      'painted-city': () => import('./i18n/voices/painted-city.uk.json').then((m) => m.default),
    },
  }),
});

/** Тексти для дизайну: без свого голосу — голос «Дошки», без нього — спільні. Збій голосу — тихо. */
export async function loadTourTexts(source: TourTextSource, theme: ThemeId): Promise<TourTexts> {
  const voice = source.voices[theme] ?? source.voices[DEFAULT_THEME];
  const [common, over] = await Promise.all([
    source.common(),
    voice ? voice().catch(() => ({})) : {},
  ]);
  return merge(common, over) as TourTexts;
}

function merge(base: unknown, over: unknown): unknown {
  if (!isNode(base)) return typeof over === 'string' ? over : base;
  if (!isNode(over)) return base;
  return Object.fromEntries(Object.entries(base).map(([k, v]) => [k, merge(v, over[k])]));
}

const isNode = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

/** Підставляє `{{ім'я}}`; невідоме лишається порожнім. */
export function fillText(text: string, params: Readonly<Record<string, unknown>>): string {
  return text.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, name: string) => String(params[name] ?? ''));
}
