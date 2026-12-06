import { DestroyRef, Injectable, inject } from '@angular/core';
import { NavigationEnd, NavigationStart, Router } from '@angular/router';

/** Шлях без query й фрагмента: зміна лише фільтрів (`?…`) — та сама сторінка. */
function pathOf(url: string): string {
  return url.split(/[?#]/, 1)[0] ?? url;
}

/**
 * Нова сторінка відкривається згори. Роутер сам прокрутку не скидає (`scrollPositionRestoration`
 * вимкнено, бо «enabled» підкидав би вгору й при кожній зміні фільтрів у query): без цього картка
 * гри внизу пошуку відкривала сторінку гри посередині, а вхід — головну прокрученою на висоту форми.
 * Не чіпаємо: «Назад/Вперед» (браузер повертає збережену позицію), посилання з якорем (`#contacts`
 * прокручує сама сторінка) і зміну лише query.
 */
@Injectable({ providedIn: 'root' })
export class ScrollOnNavigate {
  constructor() {
    const router = inject(Router);
    let lastPath: string | null = null;
    let historyMove = false;
    const sub = router.events.subscribe((e) => {
      if (e instanceof NavigationStart) {
        historyMove = e.navigationTrigger === 'popstate';
        return;
      }
      if (!(e instanceof NavigationEnd)) return;
      const url = e.urlAfterRedirects;
      const path = pathOf(url);
      const changed = lastPath !== null && path !== lastPath;
      lastPath = path;
      if (!changed || historyMove || url.includes('#')) return;
      globalThis.scrollTo?.({ top: 0, left: 0, behavior: 'instant' });
    });
    inject(DestroyRef).onDestroy(() => sub.unsubscribe());
  }
}
