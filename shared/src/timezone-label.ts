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
