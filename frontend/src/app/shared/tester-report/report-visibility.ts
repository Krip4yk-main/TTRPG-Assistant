import { DOCUMENT } from '@angular/common';
import { DestroyRef, InjectionToken, inject, signal, type Signal } from '@angular/core';
import { runtimeConfig } from '../../../environments/runtime-config';

/** Вузький екран: кнопка — в підвалі й меню (та сама межа, що в стилях підвалу). */
export const REPORT_NARROW_QUERY = '(max-width: 599.98px)';

/** Середовище розгортання (токен — щоб тести підміняли). */
export const DEPLOY_ENV = new InjectionToken<string>('DEPLOY_ENV', {
  providedIn: 'root',
  factory: () => runtimeConfig.deployEnv,
});

/** Чи екран вузький (у контексті впровадження; слухач знімається разом із власником). */
export function reportNarrow(): Signal<boolean> {
  const media = inject(DOCUMENT).defaultView?.matchMedia?.(REPORT_NARROW_QUERY) ?? null;
  const narrow = signal(!!media?.matches);
  const onMedia = (e: MediaQueryListEvent) => narrow.set(e.matches);
  media?.addEventListener?.('change', onMedia);
  inject(DestroyRef).onDestroy(() => media?.removeEventListener?.('change', onMedia));
  return narrow.asReadonly();
}

/** Хто бачить звіт: на dev — усі, поза dev — лише ті, хто ввійшов. */
export const canReport = (deployEnv: string, signedIn: boolean): boolean =>
  deployEnv === 'dev' || signedIn;

/** Префікс текстів: на dev — «Повідомити», поза dev — «Відгук». */
export const reportTexts = (deployEnv: string): string =>
  deployEnv === 'dev' ? 'testerReport' : 'testerReport.feedback';
