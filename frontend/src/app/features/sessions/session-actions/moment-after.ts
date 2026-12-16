import { formatDateTime, formatTime } from '../../../core/i18n/dates';

const day = (iso: string, timeZone: string): string => {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date(iso));
  } catch {
    return new Intl.DateTimeFormat('en-CA').format(new Date(iso));
  }
};

/**
 * Момент після початку сесії: того ж дня (у поясі глядача) — лише час (`23:30`), іншого — з
 * датою (`17 груд. 2026 р., 00:30`).
 */
export function momentAfter(iso: string, startIso: string, timeZone: string): string {
  return day(iso, timeZone) === day(startIso, timeZone)
    ? formatTime(iso, timeZone)
    : formatDateTime(iso, timeZone);
}
