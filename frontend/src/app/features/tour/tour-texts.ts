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
 * Голоси дизайнів. Новий голос: файл `i18n/voices/<дизайн>.uk.json` і рядок
 * `'<дизайн>': () => import('./i18n/voices/<дизайн>.uk.json').then((m) => m.default)`.
 */
export const TOUR_TEXT_SOURCE = new InjectionToken<TourTextSource>('TOUR_TEXT_SOURCE', {
  providedIn: 'root',
  factory: () => ({
    common: () => import('./i18n/tour.uk.json').then((m) => m.default),
    voices: {},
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
