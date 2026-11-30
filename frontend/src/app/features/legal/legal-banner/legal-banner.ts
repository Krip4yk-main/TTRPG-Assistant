import {
  ChangeDetectionStrategy,
  Component,
  DOCUMENT,
  computed,
  inject,
  signal,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { TranslatePipe } from '@ngx-translate/core';
import { toApiError } from '../../../core/api/api-error';
import { LegalNoticeStore } from '../../../core/legal/legal-notice.store';

/**
 * Плашка про умови й політику під шапкою: у потоці сторінки, тож нічого не заступає. Коли
 * показувати — `LegalNoticeStore`.
 */
@Component({
  selector: 'nri-legal-banner',
  imports: [MatButtonModule, RouterLink, TranslatePipe],
  templateUrl: './legal-banner.html',
  styleUrl: './legal-banner.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[class.empty]': '!notice()' },
})
export class LegalBanner {
  private readonly store = inject(LegalNoticeStore);
  private readonly doc = inject(DOCUMENT);

  protected readonly notice = this.store.notice;
  protected readonly docs = computed(() => {
    const n = this.notice();
    return n?.kind === 'accept' ? n.docs : null;
  });
  protected readonly textKey = computed(() => {
    const docs = this.docs();
    if (!docs) return 'legal.banner.info';
    return `legal.banner.accept.${docs.length > 1 ? 'both' : docs[0]}`;
  });
  /** Лише політика — з нею ознайомлюються, а не приймають її. */
  protected readonly acceptKey = computed(() => {
    const docs = this.docs();
    return `legal.banner.${docs?.length === 1 && docs[0] === 'privacy' ? 'readButton' : 'acceptButton'}`;
  });
  protected readonly busy = signal(false);
  /** Ключ i18n помилки прийняття. */
  protected readonly error = signal<string | null>(null);

  protected dismiss(): void {
    this.error.set(null);
    this.store.dismiss();
    this.focusPage();
  }

  protected async accept(): Promise<void> {
    const docs = this.docs();
    if (!docs || this.busy()) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      await this.store.accept(docs);
      this.focusPage();
    } catch (err) {
      // `VALIDATION` — на сервері інша редакція (сайт оновлюється): треба оновити сторінку.
      const outdated = toApiError(err).code === 'VALIDATION';
      this.error.set(outdated ? 'legal.banner.outdated' : 'legal.banner.failed');
    } finally {
      this.busy.set(false);
    }
  }

  /** Рядок зник разом із кнопкою — фокус на вміст сторінки. */
  private focusPage(): void {
    this.doc.getElementById('main-content')?.focus({ preventScroll: true });
  }
}
