/**
 * Зрозуміла назва часового поясу: «Київ (UTC+2)» замість `Europe/Kyiv`. Назву міста дає
 * `cityName` — з перекладів мови сайту (`timezones.city.<IANA>`); немає перекладу — місто з
 * назви IANA латиницею («Buenos Aires»). Зміщення — на дату `at` (літній час враховано).
 */
/** Переклад назви міста поясу; `undefined` — перекладу немає. */
export type TimezoneCityName = (tz: string) => string | undefined;

/** Місто поясу: переклад, якщо є, інакше — остання частина назви IANA. */
export function timezoneCity(tz: string, cityName?: TimezoneCityName): string {
  return cityName?.(tz) ?? tz.split('/').pop()!.replace(/_/g, ' ');
}

/** Зміщення від UTC на дату `at`: «UTC+2», «UTC−3:30», «UTC+0». Невідомий пояс — порожньо. */
export function timezoneOffset(tz: string, at: Date = new Date()): string {
  let name: string | undefined;
  try {
    name = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'shortOffset' })
      .formatToParts(at)
      .find((p) => p.type === 'timeZoneName')?.value;
  } catch {
    return '';
  }
  if (!name) return '';
  const m = /^GMT(?:([+-])(\d{1,2})(?::(\d{2}))?)?$/.exec(name);
  if (!m) return '';
  if (!m[1]) return 'UTC+0';
  const sign = m[1] === '-' ? '−' : '+';
  return `UTC${sign}${Number(m[2])}${m[3] && m[3] !== '00' ? ':' + m[3] : ''}`;
}

/** Зміщення від UTC у хвилинах на дату `at` (Київ узимку — 120, Торонто — −300); невідомий — `null`. */
export function timezoneOffsetMinutes(tz: string, at: Date = new Date()): number | null {
  const label = timezoneOffset(tz, at);
  const m = /^UTC([+−])(\d+)(?::(\d{2}))?$/.exec(label);
  if (!m) return null;
  const minutes = Number(m[2]) * 60 + Number(m[3] ?? 0);
  return m[1] === '−' ? -minutes : minutes;
}

/**
 * Пояси за зміщенням від UTC (від «−» до «+»), а з однаковим зміщенням — за підписом (містом).
 * Невідомі — у кінці.
 */
export function sortTimezonesByOffset(
  zones: readonly string[],
  label: (tz: string) => string,
  at: Date = new Date(),
): string[] {
  const keyed = zones.map((tz) => ({ tz, off: timezoneOffsetMinutes(tz, at), name: label(tz) }));
  keyed.sort(
    (a, b) => (a.off ?? Infinity) - (b.off ?? Infinity) || a.name.localeCompare(b.name, 'uk'),
  );
  return keyed.map((k) => k.tz);
}

/** «Київ (UTC+2)»; `UTC` — «UTC»; невідомий пояс — як є. */
export function timezoneLabel(
  tz: string,
  cityName?: TimezoneCityName,
  at: Date = new Date(),
): string {
  const offset = timezoneOffset(tz, at);
  if (!offset) return tz;
  if (tz === 'UTC' || tz === 'Etc/UTC') return 'UTC';
  return `${timezoneCity(tz, cityName)} (${offset})`;
}
