import { type ViewMode, isViewMode } from '@nri/shared';

const KEY = 'nri.tour';

/** Скільки після виходу зі сторінки (вхід через провайдера) показ ще продовжується. */
export const RUN_TTL_MS = 10 * 60_000;

/**
 * Показ, відкритий у цій вкладці (`sessionStorage`): продовжується після перезавантаження чи
 * недовгого виходу на інший сайт. Вкладку, відкриту знову чи відновлену браузером пізніше, і копію
 * вкладки веде сервер («Перенести»).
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
  /** Годинник вкладки, коли показ записано чи сторінку залишено. */
  at: number;
  /** Сторінку залишено (`pagehide`): у копії відкритої вкладки цього немає. */
  left: boolean;
}

/** Чи продовжувати показ зі сховища після завантаження сторінки. */
export function canResume(run: StoredRun, now = Date.now()): boolean {
  const [entry] = performance.getEntriesByType?.('navigation') ?? [];
  if ((entry as PerformanceNavigationTiming | undefined)?.type === 'reload') return true;
  return run.left && Math.abs(now - run.at) <= RUN_TTL_MS;
}

export function readRun(userId: number): StoredRun | null {
  try {
    const raw: unknown = JSON.parse(sessionStorage.getItem(KEY) ?? 'null');
    const { u, step, viewBefore, viewSet, at, left } = (raw ?? {}) as Partial<StoredRun>;
    if (u !== userId || typeof step !== 'string') return null;
    return {
      u,
      step,
      viewBefore: isViewMode(viewBefore) ? viewBefore : null,
      viewSet: isViewMode(viewSet) ? viewSet : null,
      at: typeof at === 'number' ? at : 0,
      left: left === true,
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
