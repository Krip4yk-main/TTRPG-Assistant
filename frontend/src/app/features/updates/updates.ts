import { ChangeDetectionStrategy, Component } from '@angular/core';
import { TranslatePipe } from '@ngx-translate/core';
import { fromIsoDate } from '../../core/i18n/dates';
import { LegalLine } from '../legal/legal-line';
import { UPDATES } from './updates.uk';

const DATE = new Intl.DateTimeFormat('uk-UA', { dateStyle: 'long' });

/** «Що нового»: оновлення сайту від 1.0, найновіше — вгорі. */
@Component({
  selector: 'nri-updates',
  imports: [LegalLine, TranslatePipe],
  templateUrl: './updates.html',
  styleUrl: './updates.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class Updates {
  protected readonly updates = UPDATES.map((u) => ({
    ...u,
    dateText: DATE.format(fromIsoDate(u.date)),
  }));
}
