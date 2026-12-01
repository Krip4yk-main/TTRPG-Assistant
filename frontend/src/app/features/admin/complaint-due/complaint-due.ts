import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { TranslatePipe } from '@ngx-translate/core';
import { COMPLAINT_DUE_HOURS, type ComplaintReason } from '@nri/shared';
import { AdminDatePipe } from '../admin-date.pipe';

/** Строк відповіді на термінову скаргу (звичайним — нічого); минув — виділено. */
@Component({
  selector: 'nri-complaint-due',
  imports: [TranslatePipe, AdminDatePipe],
  templateUrl: './complaint-due.html',
  styleUrl: './complaint-due.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ComplaintDue {
  readonly reason = input.required<string>();
  readonly createdAt = input.required<string>();

  protected readonly due = computed(() => {
    const hours = COMPLAINT_DUE_HOURS[this.reason() as ComplaintReason];
    return hours ? new Date(Date.parse(this.createdAt()) + hours * 3_600_000).toISOString() : null;
  });
  protected readonly late = computed(() => Date.parse(this.due() ?? '') < Date.now());
}
