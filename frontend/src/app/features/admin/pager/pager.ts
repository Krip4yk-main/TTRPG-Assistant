import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { TranslatePipe } from '@ngx-translate/core';
import { LoadMore } from '../../../shared/load-more/load-more';
import type { PagedView } from '../paged';

/** Стан списку адмінки під ним: завантаження, помилка з повтором, «порожньо», довантаження при прокрутці. */
@Component({
  selector: 'nri-admin-pager',
  imports: [MatButtonModule, TranslatePipe, LoadMore],
  templateUrl: './pager.html',
  styleUrl: './pager.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AdminPager {
  readonly list = input.required<PagedView>();
  /** Ключ i18n для порожнього списку. */
  readonly emptyKey = input('admin.empty');

  protected retry(): void {
    const l = this.list();
    void (l.loaded() ? l.more() : l.reload());
  }
}
