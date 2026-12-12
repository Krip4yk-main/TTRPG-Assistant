import { Injectable } from '@angular/core';
import { type TranslateLoader, type TranslationObject } from '@ngx-translate/core';
import { type Observable, defer, from } from 'rxjs';

/**
 * Тексти сайту — окремий чанк збірки (`chunk-<хеш>.js`), а не запит до `/assets/i18n/uk.json`: ім'я з хешем
 * кешується надовго в браузері й у Cloudflare (JSON він не кешує), а без текстів не малюється жодна сторінка.
 * Мова одна — українська.
 */
@Injectable()
export class BundledTranslationsLoader implements TranslateLoader {
  getTranslation(): Observable<TranslationObject> {
    return defer(() =>
      from(import('../../../assets/i18n/uk.json').then((m) => m.default as TranslationObject)),
    );
  }
}
