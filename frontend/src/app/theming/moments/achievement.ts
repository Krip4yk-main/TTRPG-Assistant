import { Injectable } from '@angular/core';

/** Ачівки, сцену яких уже показано (або які були до першого відкриття), — на браузер і людину. */
export const ACHIEVEMENT_STORAGE_KEY = 'nri.moments.achievements';

/**
 * Момент `achievement`: сцена грає один раз — на найновішій ачівці, якої людина ще не бачила на
 * сторінці «Мої ачівки»; решта нових лише позначаються показаними. Недоступне сховище — сцени
 * немає зовсім (інакше грала б щоразу).
 */
@Injectable({ providedIn: 'root' })
export class AchievementMoment {
  /** Найновіший ще не показаний ключ із `keys` (новіші першими) або `null`; позначає всі. */
  take(person: string, keys: readonly string[]): string | null {
    try {
      const raw: unknown = JSON.parse(localStorage.getItem(ACHIEVEMENT_STORAGE_KEY) ?? '{}');
      const all = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
      const seen = Array.isArray(all[person]) ? (all[person] as unknown[]) : [];
      const fresh = keys.find((k) => !seen.includes(k)) ?? null;
      if (fresh !== null) {
        const next = { ...all, [person]: [...new Set([...seen, ...keys])] };
        localStorage.setItem(ACHIEVEMENT_STORAGE_KEY, JSON.stringify(next));
      }
      return fresh;
    } catch {
      return null;
    }
  }
}
