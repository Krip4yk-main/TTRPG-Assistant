import type { SessionLostReason } from '../realtime/socket.service';
import { Subject } from 'rxjs';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TitleStrategy, provideRouter } from '@angular/router';
import {
  TranslateService,
  provideTranslateLoader,
  provideTranslateService,
} from '@ngx-translate/core';
import { authInterceptor } from '../api/auth.interceptor';
import { SocketService } from '../realtime/socket.service';
import { TranslatedTitleStrategy } from './translated-title.strategy';
import { BundledTranslationsLoader } from './translations-loader';

/**
 * Тексти — чанк збірки з хешем, а не запит до `/assets/i18n/uk.json`: той щоразу йшов повз кеш Cloudflare,
 * і перше відкриття сайту чекало на нього кілька секунд.
 */
describe('завантаження текстів сайту', () => {
  it('translate.instant повертає текст з uk.json без HTTP-запиту', async () => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withInterceptors([authInterceptor])),
        provideHttpClientTesting(),
        provideRouter([]),
        { provide: TitleStrategy, useExisting: TranslatedTitleStrategy },
        provideTranslateService({
          loader: provideTranslateLoader(BundledTranslationsLoader),
          fallbackLang: 'uk',
          lang: 'uk',
        }),
        {
          provide: SocketService,
          useValue: {
            connect: vi.fn(),
            disconnect: vi.fn(),
            sessionLost$: new Subject<SessionLostReason>(),
          },
        },
      ],
    });
    const translate = TestBed.inject(TranslateService);
    const ctrl = TestBed.inject(HttpTestingController);

    await vi.waitFor(() => expect(translate.instant('app.title')).toBe('НРІ Асистент'));
    ctrl.verify();
  });
});
