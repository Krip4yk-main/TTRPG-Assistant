import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { TranslatePipe } from '@ngx-translate/core';
import { CatalogStore } from '../../core/catalog/catalog.store';
import { LoadMore } from '../../shared/load-more/load-more';
import { Chunked } from '../../shared/load-more/chunked';

/**
 * «Системи» (`/systems`, План 56): системи каталогу з правовласниками й посиланнями на них.
 * Назви — торгові марки власників; сайт із ними не пов'язаний.
 */
@Component({
  selector: 'nri-systems-page',
  imports: [RouterLink, TranslatePipe, LoadMore],
  templateUrl: './systems-page.html',
  styleUrl: './systems-page.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SystemsPage {
  private readonly catalog = inject(CatalogStore);
  /** `null` — ще вантажимо. */
  protected readonly systems = computed(() => this.catalog.catalog()?.systems ?? null);
  /** Каталог уже весь на сторінці — показуємо частинами без запитів (План 77). */
  protected readonly chunk = new Chunked(computed(() => this.systems() ?? []));

  constructor() {
    void this.catalog.load();
  }
}
