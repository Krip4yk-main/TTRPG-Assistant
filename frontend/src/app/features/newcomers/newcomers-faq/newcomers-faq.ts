import { DOCUMENT } from '@angular/common';
import { ChangeDetectionStrategy, Component, DestroyRef, inject } from '@angular/core';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { putJsonLd } from '../../../core/seo/json-ld';
import { FAQ_KEYS } from '../newcomers-chapters';

const LD_ID = 'nri-newcomers-faq-ld';

/**
 * «Питання» (План 73): короткі відповіді-розгортки. Поки розділ відкрито, у `<head>` лежить
 * розмітка schema.org `FAQPage` з тими самими текстами — для розширеної видачі пошуковиків.
 */
@Component({
  selector: 'nri-newcomers-faq',
  imports: [TranslatePipe],
  templateUrl: './newcomers-faq.html',
  styleUrl: './newcomers-faq.less',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class NewcomersFaq {
  protected readonly keys = FAQ_KEYS;

  constructor() {
    const doc = inject(DOCUMENT);
    const translate = inject(TranslateService);
    const base = 'newcomers.guide.faq.items';
    const ld = {
      '@context': 'https://schema.org',
      '@type': 'FAQPage',
      mainEntity: FAQ_KEYS.map((k) => ({
        '@type': 'Question',
        name: translate.instant(`${base}.${k}.q`) as string,
        acceptedAnswer: { '@type': 'Answer', text: translate.instant(`${base}.${k}.a`) as string },
      })),
    };
    inject(DestroyRef).onDestroy(putJsonLd(doc, LD_ID, ld));
  }
}
