import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { MatIconButton } from '@angular/material/button';
import { MatIcon } from '@angular/material/icon';
import { TranslatePipe } from '@ngx-translate/core';

/**
 * Хрестик «Очистити» в полі (`<nri-field-clear matSuffix [field]="…" (cleared)="…" />`): скидає
 * лише це поле. Клік не доходить до поля — список не відкривається.
 */
@Component({
  selector: 'nri-field-clear',
  imports: [MatIconButton, MatIcon, TranslatePipe],
  templateUrl: './field-clear.html',
  styleUrl: './field-clear.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class FieldClear {
  /** Назва поля (уже перекладена) — для підпису кнопки. */
  readonly field = input.required<string>();
  readonly cleared = output<void>();

  protected clear(event: Event): void {
    event.stopPropagation();
    event.preventDefault();
    this.cleared.emit();
  }
}
