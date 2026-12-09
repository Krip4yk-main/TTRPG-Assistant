import {
  FINISHED_APPLICATION_STATUSES,
  type ApplicationStatus,
  type FinishedApplicationStatus,
} from '@nri/shared';

/**
 * Завершені заявки (відхилені, відкликані, скасовані, прострочені) приходять із сервера сторінками
 * (План 77) — і в «Моїх заявках», і в заявках на гру в майстра. Тут спільне для обох.
 */
export type FinishedCursors = Partial<Record<FinishedApplicationStatus, number>>;

interface Paged {
  id: number;
  status: ApplicationStatus;
}

/** Завершена заявка — її група приходить із сервера сторінками. */
export function isFinished(s: string): s is FinishedApplicationStatus {
  return (FINISHED_APPLICATION_STATUSES as readonly string[]).includes(s);
}

export function withCursor(
  m: FinishedCursors,
  s: FinishedApplicationStatus,
  next: number | null,
): FinishedCursors {
  const copy = { ...m };
  if (next === null) delete copy[s];
  else copy[s] = next;
  return copy;
}

/**
 * Свіжий огляд замість старого списку, але вже довантажені старіші сторінки завершених груп
 * лишаються (разом зі своїм курсором) — оновлення за банером не скидає прокручене.
 */
export function mergeOverview<T extends Paged>(
  prev: readonly T[] | null,
  prevCursors: FinishedCursors,
  fresh: { items: T[]; more: FinishedCursors },
): { items: T[]; cursors: FinishedCursors } {
  const items = [...fresh.items];
  let cursors = { ...fresh.more };
  const ids = new Set(items.map((a) => a.id));
  for (const s of FINISHED_APPLICATION_STATUSES) {
    const page = fresh.items.filter((a) => a.status === s);
    if (!page.length || fresh.more[s] === undefined) continue;
    const oldest = Math.min(...page.map((a) => a.id));
    const below = (prev ?? []).filter((a) => a.status === s && a.id < oldest && !ids.has(a.id));
    if (!below.length) continue;
    items.push(...below);
    cursors = withCursor(cursors, s, prevCursors[s] ?? null);
  }
  return { items, cursors };
}
