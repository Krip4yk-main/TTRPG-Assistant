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
import { TranslatePipe } from '@ngx-translate/core';
import { DEFAULT_TIMEZONE, selectableTimezones } from '@nri/shared';
import { eagerErrorState } from '../profile-validators';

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
  /** Обраний пояс на мить відкриття — першим у повному списку. */
  private readonly current = signal('');
  private readonly all = supportedTimezones();

  protected readonly options = computed(() => {
    const q = this.query().trim().toLowerCase().replace(/\s+/g, '_');
    if (q) return this.all.filter((tz) => tz.toLowerCase().includes(q));
    const current = this.current();
    return this.all.includes(current)
      ? [current, ...this.all.filter((tz) => tz !== current)]
      : this.all;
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
    this.current.set(value);
    // Позначка — і в поясу, який підставив сайт: сама вона ставиться лише після вибору зі списку.
    afterNextRender(
      () => {
        for (const option of this.trigger().autocomplete.options) {
          if (option.value === value) option.select(false);
          else option.deselect(false);
        }
      },
      { injector: this.injector },
    );
  }
}
