import { Pipe, inject, type PipeTransform } from '@angular/core';
import { TranslateService } from '@ngx-translate/core';
import { timezoneLabel, type TimezoneCityName } from '@nri/shared';

/**
 * Назва міста поясу мовою сайту: `timezones.city.<IANA>` у перекладах; немає перекладу —
 * `undefined` (тоді місто з назви IANA латиницею).
 */
export function translatedCity(translate: TranslateService): TimezoneCityName {
  return (tz) => {
    const key = `timezones.city.${tz}`;
    const value: unknown = translate.instant(key);
    return typeof value === 'string' && value !== key ? value : undefined;
  };
}

/**
 * `Europe/Kyiv` → «Київ (UTC+2)» мовою сайту (зміщення на сьогодні). Порожньо — порожньо.
 * Нечистий: назва змінюється разом із мовою.
 */
@Pipe({ name: 'tzLabel', pure: false })
export class TimezoneLabelPipe implements PipeTransform {
  private readonly city = translatedCity(inject(TranslateService));

  transform(tz: string | null | undefined): string {
    return tz ? timezoneLabel(tz, this.city) : '';
  }
}
