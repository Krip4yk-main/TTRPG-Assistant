import { ElementRef, Injector, afterNextRender, effect, inject, untracked } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';

/**
 * Посилання «До поля» з попередження про текст: `#fragment` → фокус на полі сторінки, щойно вона
 * готова. Фрагмент потім прибираємо з адреси, щоб те саме посилання спрацювало ще раз.
 */
export function focusFieldFromFragment(
  ready: () => boolean,
  selectors: Readonly<Record<string, string>>,
): void {
  const route = inject(ActivatedRoute);
  const router = inject(Router);
  const injector = inject(Injector);
  const host = inject<ElementRef<HTMLElement>>(ElementRef);
  const fragment = toSignal(route.fragment);
  effect(() => {
    const name = fragment();
    if (!name || !ready() || !Object.hasOwn(selectors, name)) return;
    untracked(() =>
      afterNextRender(
        () => {
          const field = host.nativeElement.querySelector<HTMLElement>(selectors[name]!);
          field?.scrollIntoView?.({ block: 'center' });
          field?.focus({ preventScroll: true });
          void router.navigate([], {
            relativeTo: route,
            queryParamsHandling: 'preserve',
            replaceUrl: true,
          });
        },
        { injector },
      ),
    );
  });
}
