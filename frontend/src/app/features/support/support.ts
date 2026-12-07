import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { TranslatePipe } from '@ngx-translate/core';
import { SUPPORT_PAGE_URL } from '../../core/support/support';

/**
 * «Підтримати проєкт» (План 71): навіщо підтримка і кнопка на сторінку monobank «Бази» проєкту,
 * де після оплати людина отримує листівку-подяку. Доступна всім, зокрема гостям.
 */
@Component({
  selector: 'nri-support',
  imports: [MatButtonModule, MatIconModule, TranslatePipe],
  templateUrl: './support.html',
  styleUrl: './support.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class Support {
  protected readonly url = inject(SUPPORT_PAGE_URL);
}
