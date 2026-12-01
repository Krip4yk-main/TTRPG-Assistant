import { achievementDef, type AchievementDef } from '@nri/shared';

/** Ключі текстів ачівки: ступені років мають одну назву, число — у параметрі. */
export interface AchievementText {
  nameKey: string;
  hintKey: string;
  params: { n: number };
}

export function achievementText(key: string): AchievementText {
  const def = achievementDef(key);
  const id = def?.group ?? key;
  return {
    nameKey: `achievements.names.${id}`,
    hintKey: `achievements.hints.${id}`,
    params: { n: def?.target ?? 1 },
  };
}

/** Число на бейджі (роки); решта — без числа. */
export const achievementNumber = (def: AchievementDef | undefined): number | null =>
  def?.group ? def.target : null;

/** «4,5» — відсоток рідкості (дрібніше за 0,1 — «0,1»). */
export function formatRarity(percent: number): string {
  return new Intl.NumberFormat('uk-UA', { maximumFractionDigits: 1 }).format(
    Math.max(0.1, percent),
  );
}
