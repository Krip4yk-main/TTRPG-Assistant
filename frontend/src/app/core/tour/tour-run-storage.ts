import { type ViewMode, isViewMode } from '@nri/shared';

const KEY = 'nri.tour';

/**
 * Показ, відкритий у цій вкладці: переживає перезавантаження й повернення з входу через
 * провайдера (`sessionStorage`), тож навчання продовжується, а не чекає добу. Закрита вкладка —
 * запису немає, діє «Перенести» на сервері.
 */
export interface StoredRun {
  /** Користувач: чужий показ не продовжуємо. */
  u: number;
  /** Крок, на якому зупинились. */
  step: string;
  /** Вид до навчання, який треба повернути наприкінці. */
  viewBefore: ViewMode | null;
  /** Вид, у який перемкнуло саме навчання. */
  viewSet: ViewMode | null;
}

export function readRun(userId: number): StoredRun | null {
  try {
    const raw: unknown = JSON.parse(sessionStorage.getItem(KEY) ?? 'null');
    const { u, step, viewBefore, viewSet } = (raw ?? {}) as Partial<StoredRun>;
    if (u !== userId || typeof step !== 'string') return null;
    return {
      u,
      step,
      viewBefore: isViewMode(viewBefore) ? viewBefore : null,
      viewSet: isViewMode(viewSet) ? viewSet : null,
    };
  } catch {
    return null;
  }
}

export function writeRun(run: StoredRun): void {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(run));
  } catch {
    // Сховище недоступне — перезавантаження діятиме як «Перенести».
  }
}

export function clearRun(): void {
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    // Сховище недоступне — прибирати нічого.
  }
}
