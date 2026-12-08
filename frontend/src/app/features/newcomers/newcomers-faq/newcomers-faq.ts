import { DOCUMENT } from '@angular/common';
import { ChangeDetectionStrategy, Component, DestroyRef, inject, Renderer2 } from '@angular/core';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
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
    const renderer = inject(Renderer2);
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
    doc.getElementById(LD_ID)?.remove();
    const script = renderer.createElement('script') as HTMLScriptElement;
    script.id = LD_ID;
    script.type = 'application/ld+json';
    // `<` не дасть тексту закрити тег скрипту.
    script.textContent = JSON.stringify(ld).replace(/</g, '\u003c');
    renderer.appendChild(doc.head, script);
    inject(DestroyRef).onDestroy(() => script.remove());
  }
}
