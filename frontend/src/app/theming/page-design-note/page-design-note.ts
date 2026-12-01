import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { TranslatePipe } from '@ngx-translate/core';
import { THEME_REGISTRY } from '../theme.registry';
import { ThemeService } from '../theme.service';

/**
 * Рядок на сторінці, яку показано в дизайні її власника: який це дизайн і кнопка «У моєму
 * дизайні» (до закриття вкладки; назовсім — у «Вигляді»). Власний дизайн такий самий або показ
 * вимкнено в акаунті — рядка немає.
 */
@Component({
  selector: 'nri-page-design-note',
  imports: [MatButtonModule, MatIconModule, TranslatePipe],
  templateUrl: './page-design-note.html',
  styleUrl: './page-design-note.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PageDesignNote {
  private readonly themes = inject(ThemeService);
  private readonly registry = inject(THEME_REGISTRY);

  protected readonly off = this.themes.pageDesignOff;
  protected readonly label = computed(() => {
    const id = this.themes.pageDesign();
    return id ? this.registry[id].labelKey : null;
  });

  protected toggle(): void {
    this.themes.setPageDesignOff(!this.off());
  }
}
