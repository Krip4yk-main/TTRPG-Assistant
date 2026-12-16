import {
  type ApplicationConfig,
  inject,
  provideAppInitializer,
  provideBrowserGlobalErrorListeners,
} from '@angular/core';
import { provideHttpClient, withInterceptors, withXsrfConfiguration } from '@angular/common/http';
import {
  TitleStrategy,
  provideRouter,
  withComponentInputBinding,
  withNavigationErrorHandler,
} from '@angular/router';
import { reloadOnChunkError } from './core/updates/chunk-reload';
import { MAT_ICON_DEFAULT_OPTIONS } from '@angular/material/icon';
import { provideTranslateLoader, provideTranslateService } from '@ngx-translate/core';
import { routes } from './app.routes';
import { authInterceptor } from './core/api/auth.interceptor';
import { trafficInterceptor } from './core/traffic/traffic.interceptor';
import { TrafficVisit } from './core/traffic/traffic-visit';
import { AuthStore } from './core/auth/auth.store';
import { PublicConfigStore } from './core/config/public-config.store';
import { BundledTranslationsLoader } from './core/i18n/translations-loader';
import { TranslatedTitleStrategy } from './core/i18n/translated-title.strategy';
import { ViewModeRouting } from './core/view-mode/view-mode-routing';
import { ScrollOnNavigate } from './core/navigation/scroll-on-navigate';
import { ThemeService } from './theming/theme.service';
import { Splash } from './core/splash/splash';
import { registerStarIcon } from './shared/star-icon/star-icon';

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    // Стара вкладка після випуску: частина сайту зникла з сервера → повне завантаження адреси.
    provideRouter(
      routes,
      withComponentInputBinding(),
      withNavigationErrorHandler(reloadOnChunkError),
    ),
    { provide: TitleStrategy, useExisting: TranslatedTitleStrategy },
    // Бекенд ставить куку nri_csrf на будь-який GET; Angular дублює її в заголовок
    // для всіх не-GET запитів на той самий origin.
    provideHttpClient(
      withXsrfConfiguration({ cookieName: 'nri_csrf', headerName: 'X-CSRF-Token' }),
      // 401 посеред сесії → очищення стану й перехід на /login?returnTo=…
      withInterceptors([authInterceptor, trafficInterceptor]),
    ),
    provideTranslateService({
      loader: provideTranslateLoader(BundledTranslationsLoader),
      fallbackLang: 'uk',
      lang: 'uk',
    }),
    { provide: MAT_ICON_DEFAULT_OPTIONS, useValue: { fontSet: 'material-symbols-outlined' } },
    // Перше завантаження /api/me (і кука CSRF) — до першої навігації; потім чинний дизайн
    // (права з /me) і його слоти — до першого рендера, без мигання. Вид за сторінкою
    // (`ViewModeRouting`) слухає роутер ще до першої навігації.
    // Зірка рейтингу (SVG із заливкою за дизайном) — `<mat-icon svgIcon="nri-star">`.
    provideAppInitializer(registerStarIcon),
    provideAppInitializer(async () => {
      // Публічні налаштування — паралельно, без очікування: першому рендеру не заважають.
      void inject(PublicConfigStore).ensureLoaded();
      const auth = inject(AuthStore);
      const theme = inject(ThemeService);
      const visit = inject(TrafficVisit);
      inject(ViewModeRouting);
      inject(ScrollOnNavigate);
      await auth.load();
      visit.report();
      await theme.init();
    }),
    // Екран завантаження з index.html ховається, коли перша сторінка готова (не блокує старт).
    provideAppInitializer(() => {
      void inject(Splash).hideWhenReady();
    }),
  ],
};
