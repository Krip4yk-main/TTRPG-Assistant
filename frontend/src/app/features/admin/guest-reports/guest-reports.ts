import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatButtonToggleModule } from '@angular/material/button-toggle';
import { MatDialog } from '@angular/material/dialog';
import { MatIconModule } from '@angular/material/icon';
import { TranslatePipe } from '@ngx-translate/core';
import type { GuestReportDto, GuestReportStatus } from '@nri/shared';
import { GuestReportsApi } from '../../../core/moderation/guest-reports.api';
import { AdminDatePipe } from '../admin-date.pipe';
import { DialogConflict } from '../dialog-conflict';
import { openTextDialog } from '../dialogs';
import { ComplaintDue } from '../complaint-due/complaint-due';
import { Paged } from '../paged';
import { AdminPager } from '../pager/pager';
import { AdminUserRef } from '../user-ref/user-ref';

type Filter = GuestReportStatus | 'all';

/** Звернення без акаунта (модератор+): новіші першими, «Розглянуто» з приміткою. */
@Component({
  selector: 'nri-admin-guest-reports',
  imports: [
    MatButtonModule,
    MatButtonToggleModule,
    MatIconModule,
    TranslatePipe,
    AdminDatePipe,
    AdminPager,
    AdminUserRef,
    ComplaintDue,
  ],
  templateUrl: './guest-reports.html',
  styleUrl: '../admin-list.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AdminGuestReports {
  private readonly api = inject(GuestReportsApi);
  private readonly dialog = inject(MatDialog);

  protected readonly filters: readonly Filter[] = ['new', 'processed', 'all'];
  protected readonly filter = signal<Filter>('new');
  protected readonly list = new Paged<GuestReportDto>((cursor) => {
    const f = this.filter();
    return this.api.list(f === 'all' ? null : f, cursor);
  });
  protected readonly notice = signal<string | null>(null);

  constructor() {
    void this.list.reload();
  }

  protected setFilter(f: Filter): void {
    if (f === this.filter()) return;
    this.filter.set(f);
    this.notice.set(null);
    void this.list.reload();
  }

  protected async process(r: GuestReportDto): Promise<void> {
    const saved = await openTextDialog<GuestReportDto>(this.dialog, {
      title: 'admin.reports.processTitle',
      text: 'admin.reports.processText',
      label: 'admin.note',
      required: false,
      confirm: 'admin.reports.process',
      submit: (note) => this.api.process(r.id, note),
    });
    if (saved instanceof DialogConflict) {
      this.notice.set(`errors.${saved.code}`);
      await this.list.reload();
    } else if (saved) {
      this.notice.set(null);
      if (this.filter() === 'new') this.list.remove(saved);
      else this.list.replace(saved);
    }
  }
}
