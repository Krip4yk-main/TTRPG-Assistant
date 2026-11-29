import type { ThemeId } from '@nri/shared';
import { lookup, makeT, type Translate } from './t.js';
import uk from './uk.json' with { type: 'json' };
import brassSteam from './voices/brass-steam.json' with { type: 'json' };
import dungeon from './voices/dungeon.json' with { type: 'json' };
import gothicGloom from './voices/gothic-gloom.json' with { type: 'json' };
import holoMarket from './voices/holo-market.json' with { type: 'json' };
import magicpunk from './voices/magicpunk.json' with { type: 'json' };
import neonSigns from './voices/neon-signs.json' with { type: 'json' };
import nightCity from './voices/night-city.json' with { type: 'json' };
import paintedCity from './voices/painted-city.json' with { type: 'json' };
import questBoard from './voices/quest-board.json' with { type: 'json' };
import solarGarden from './voices/solar-garden.json' with { type: 'json' };

/**
 * Голоси дизайнів сайту (План 30): рядки, що перекривають спільний словник. Факти й підстановки
 * ті самі; безпека й модерація (X-Card, санкції, скарги тощо) — лише спільні (тест `voices.test.ts`).
 */
export const VOICES = {
  'quest-board': questBoard,
  'neon-signs': neonSigns,
  'holo-market': holoMarket,
  'night-city': nightCity,
  dungeon,
  'gothic-gloom': gothicGloom,
  magicpunk,
  'brass-steam': brassSteam,
  'solar-garden': solarGarden,
  'painted-city': paintedCity,
} as const satisfies Record<ThemeId, Record<string, unknown>>;

const common = makeT();
const translators = new Map<unknown, Translate>(
  Object.entries(VOICES).map(([id, voice]) => [id, makeT(voice, uk)]),
);

/** Перекладач голосом дизайну; теми немає (старий бекенд) чи вона невідома — спільний словник. */
export function voiceT(theme: unknown): Translate {
  return translators.get(theme) ?? common;
}

/** Колишні спільні тексти (до переходу на «ви»): лишилися в уже надісланих повідомленнях. */
const LEGACY: Record<string, string[]> = {
  'actions.done.going': ['👍 Твоя відповідь: буду'],
  'actions.done.not_going': ['🙅 Твоя відповідь: не зможу'],
};

/** Усі тексти ключа: спільний, у кожному голосі й колишні (щоб упізнати рядок, написаний раніше). */
export function allTexts(key: string): string[] {
  return [uk, ...Object.values(VOICES)]
    .flatMap((dict) => lookup(dict, key) ?? [])
    .concat(LEGACY[key] ?? []);
}
