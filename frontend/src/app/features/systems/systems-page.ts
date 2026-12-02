import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { TranslatePipe } from '@ngx-translate/core';
import { CatalogStore } from '../../core/catalog/catalog.store';

/**
 * «Системи» (`/systems`, План 56): системи каталогу з правовласниками й посиланнями на них.
 * Назви — торгові марки власників; сайт із ними не пов'язаний.
 */
@Component({
  selector: 'nri-systems-page',
  imports: [RouterLink, TranslatePipe],
  templateUrl: './systems-page.html',
  styleUrl: './systems-page.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SystemsPage {
  private readonly catalog = inject(CatalogStore);
  /** `null` — ще вантажимо. */
  protected readonly systems = computed(() => this.catalog.catalog()?.systems ?? null);

  constructor() {
    void this.catalog.load();
  }
}
