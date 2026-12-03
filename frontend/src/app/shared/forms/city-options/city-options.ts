import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import {
  MatAutocomplete,
  MatAutocompleteModule,
  type MatAutocompleteSelectedEvent,
} from '@angular/material/autocomplete';
import { TranslatePipe } from '@ngx-translate/core';
import { UaCities, cityCenters, findCities, isKnownCity } from './ua-cities';

/**
 * Підказки міст для наявного поля міста (План 59): `<input … #city [matAutocomplete]="cities.panel()">`
 * і `<nri-city-options #cities [for]="city" (picked)="…" />`. Порожнє поле — обласні центри;
 * набране — міста України з областю («Біла Церква · Київська»), «розумним» пошуком; немає в
 * переліку — «Використати «…» як написано». Значення поля — лише назва міста, як і раніше.
 * `picked` — для полів без форми (пошук, «Шукаю гру»); поле з `formControlName` оновлюється само.
 */
@Component({
  selector: 'nri-city-options',
  imports: [MatAutocompleteModule, TranslatePipe],
  templateUrl: './city-options.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class CityOptions {
  private readonly cities = inject(UaCities);

  /** Поле міста, до якого прив'язано підказки. */
  readonly for = input.required<HTMLInputElement>();
  readonly picked = output<string>();

  readonly panel = viewChild.required(MatAutocomplete);

  protected readonly query = signal('');
  protected readonly centers = computed(() => cityCenters(this.cities.list()));
  protected readonly found = computed(() => findCities(this.cities.list(), this.query()));
  protected readonly typed = computed(() => {
    const q = this.query().trim();
    return q && !isKnownCity(this.cities.list(), q) ? q : '';
  });

  constructor() {
    effect((onCleanup) => {
      const el = this.for();
      const onInput = () => this.query.set(el.value);
      // Перший фокус — вантажимо перелік; набране до того теж враховується.
      const onFocus = () => {
        this.query.set(el.value);
        void this.cities.load();
      };
      el.addEventListener('input', onInput);
      el.addEventListener('focus', onFocus);
      onCleanup(() => {
        el.removeEventListener('input', onInput);
        el.removeEventListener('focus', onFocus);
      });
    });
  }

  protected onSelected(e: MatAutocompleteSelectedEvent): void {
    const value = e.option.value as string;
    this.query.set(value);
    this.picked.emit(value);
  }
}
