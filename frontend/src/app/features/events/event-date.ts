/** `YYYY-MM-DD` → «сб, 19 грудня» (без поясу: дата вже за Києвом). */
export function eventDateLabel(date: string): string {
  return new Intl.DateTimeFormat('uk', {
    weekday: 'short',
    day: 'numeric',
    month: 'long',
    timeZone: 'UTC',
  }).format(new Date(`${date}T12:00:00Z`));
}

/** «18:00–22:00» з початку й тривалості. */
export function eventTimeRange(start: string, minutes: number): string {
  const [h, m] = start.split(':').map(Number) as [number, number];
  const end = (h * 60 + m + minutes) % (24 * 60);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${start}–${pad(Math.floor(end / 60))}:${pad(end % 60)}`;
}
