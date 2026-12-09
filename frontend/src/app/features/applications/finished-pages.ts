import {
  FINISHED_APPLICATION_STATUSES,
  type ApplicationStatus,
  type FinishedApplicationStatus,
} from '@nri/shared';
import {
  type StatusCursors,
  mergeOverview as mergeStatusOverview,
} from '../../shared/load-more/status-pages';

export { withCursor } from '../../shared/load-more/status-pages';

/**
 * Завершені заявки (відхилені, відкликані, скасовані, прострочені) приходять із сервера сторінками
 * (План 77) — і в «Моїх заявках», і в заявках на гру в майстра. Тут спільне для обох.
 */
export type FinishedCursors = StatusCursors<FinishedApplicationStatus>;

/** Завершена заявка — її група приходить із сервера сторінками. */
export function isFinished(s: string): s is FinishedApplicationStatus {
  return (FINISHED_APPLICATION_STATUSES as readonly string[]).includes(s);
}

/** Свіжий огляд заявок; довантажені старіші сторінки завершених груп лишаються. */
export function mergeOverview<T extends { id: number; status: ApplicationStatus }>(
  prev: readonly T[] | null,
  prevCursors: FinishedCursors,
  fresh: { items: T[]; more: FinishedCursors },
): { items: T[]; cursors: FinishedCursors } {
  return mergeStatusOverview(
    prev,
    prevCursors,
    fresh,
    FINISHED_APPLICATION_STATUSES,
    (a) => a.status,
  );
}
