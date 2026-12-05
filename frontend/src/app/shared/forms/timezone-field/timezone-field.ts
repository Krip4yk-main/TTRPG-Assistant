import {
  ChangeDetectionStrategy,
  Component,
  type ElementRef,
  Injector,
  afterNextRender,
  computed,
  inject,
  input,
  signal,
  viewChild,
} from '@angular/core';
import { type FormControl, ReactiveFormsModule } from '@angular/forms';
import { MatAutocompleteModule, MatAutocompleteTrigger } from '@angular/material/autocomplete';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { toSignal } from '@angular/core/rxjs-interop';
import {
  DEFAULT_TIMEZONE,
  selectableTimezones,
  sortTimezonesByOffset,
  timezoneLabel,
} from '@nri/shared';
import { eagerErrorState } from '../profile-validators';
import { translatedCity } from '../../timezone-label/timezone-label.pipe';

/** Пояси для вибору: з `Intl`, з правильними назвами (`Europe/Kyiv`) і без заблокованих. */
function supportedTimezones(): string[] {
  try {
    return selectableTimezones(Intl.supportedValuesOf('timeZone'));
  } catch {
    return [DEFAULT_TIMEZONE];
  }
}

/**
 * Вибір часового поясу: список у дизайні сайту з пошуком. Фільтрує лише введене зараз: відкритий
 * на вже обраному поясі список показує всі (обраний — першим), а не самий лише він.
 */
@Component({
  selector: 'nri-timezone-field',
  imports: [
    ReactiveFormsModule,
    MatAutocompleteModule,
    MatFormFieldModule,
    MatInputModule,
    TranslatePipe,
  ],
  templateUrl: './timezone-field.html',
  styleUrl: './timezone-field.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TimezoneField {
  readonly control = input.required<FormControl<string>>();
  /** Ключі перекладу. */
  readonly label = input.required<string>();
  readonly hint = input.required<string>();
  readonly describedBy = input('');

  private readonly field = viewChild.required<ElementRef<HTMLInputElement>>('field');
  private readonly injector = inject(Injector);
  private readonly trigger = viewChild.required(MatAutocompleteTrigger);
  protected readonly errorState = eagerErrorState;
  /** Набране відтоді, як список відкрито. */
  protected readonly query = signal('');
  private readonly all = supportedTimezones();
  private readonly translate = inject(TranslateService);
  private readonly lang = toSignal(this.translate.onLangChange, { initialValue: null });
  /** Підписи «Київ (UTC+2)» мовою сайту — перераховуються лише зі зміною мови. */
  private readonly labels = computed(() => {
    this.lang();
    const city = translatedCity(this.translate);
    return new Map(this.all.map((tz) => [tz, timezoneLabel(tz, city)]));
  });
  /** У полі й у списку — підпис; значення форми лишається назвою IANA. */
  protected readonly display = (tz: string | null): string =>
    tz ? (this.labels().get(tz) ?? timezoneLabel(tz, translatedCity(this.translate))) : '';
  /** Список поясів за зміщенням від UTC (від «−» до «+»), однакове зміщення — за містом. */
  private readonly sorted = computed(() => {
    const labels = this.labels();
    return sortTimezonesByOffset(this.all, (tz) => labels.get(tz) ?? tz);
  });

  /** Пошук і за містом українською («київ»), і за назвою IANA («europe/kyiv», «new york»). */
  protected readonly options = computed(() => {
    const q = this.query().trim().toLowerCase();
    if (q) {
      const iana = q.replace(/\s+/g, '_');
      return this.sorted().filter(
        (tz) => tz.toLowerCase().includes(iana) || this.display(tz).toLowerCase().includes(q),
      );
    }
    return this.sorted();
  });

  /** Стрілка: відкриває й закриває список (клік по полю лише відкриває). */
  protected toggle(event: Event): void {
    event.stopPropagation();
    const trigger = this.trigger();
    if (trigger.panelOpen) {
      trigger.closePanel();
      return;
    }
    this.field().nativeElement.focus();
    trigger.openPanel();
  }

  protected opened(): void {
    const value = this.control().value;
    // Позначка — і в поясу, який підставив сайт: сама вона ставиться лише після вибору зі списку.
    afterNextRender(
      () => {
        for (const option of this.trigger().autocomplete.options) {
          if (option.value === value) {
            option.select(false);
            // Список за зміщенням: відкривається прокрученим до обраного поясу.
            option._getHostElement().scrollIntoView?.({ block: 'center' });
          } else option.deselect(false);
        }
      },
      { injector: this.injector },
    );
  }
}
