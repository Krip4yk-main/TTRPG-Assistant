import { DestroyRef, Directive, ElementRef, afterNextRender, inject } from '@angular/core';

/**
 * Панель, що «прилипає» (position: sticky), не виходить за низ екрана: CSS-змінна
 * `--nri-fit-top` — фактичний верх панелі у вікні зараз (поки сторінку не прокрутили, панель
 * нижче заголовка, а не одразу під шапкою). Висоту рахує CSS: `100dvh - --nri-fit-top - відступ`.
 * Оновлюється при прокрутці (будь-якого контейнера) і зміні розміру, раз на кадр.
 * Клас `nri-more-below` — у панелі нижче є ще вміст (прокрутка всередині): CSS показує внизу
 * згасання й стрілку, щоб було видно, що фільтри прокручуються.
 */
@Directive({ selector: '[nriFitViewport]' })
export class FitViewport {
  constructor() {
    const el = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    let frame = 0;
    const update = () => {
      frame = 0;
      el.style.setProperty('--nri-fit-top', `${Math.max(0, el.getBoundingClientRect().top)}px`);
      el.classList.toggle('nri-more-below', el.scrollTop + el.clientHeight < el.scrollHeight - 4);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    // Вміст панелі змінює висоту (розгорнули фільтр, з'явився календар) — перерахувати.
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule);
    afterNextRender(() => {
      update();
      addEventListener('scroll', schedule, { passive: true, capture: true });
      addEventListener('resize', schedule, { passive: true });
      resize?.observe(el);
      if (el.firstElementChild) resize?.observe(el.firstElementChild);
    });
    inject(DestroyRef).onDestroy(() => {
      resize?.disconnect();
      if (frame) cancelAnimationFrame(frame);
      removeEventListener('scroll', schedule, { capture: true });
      removeEventListener('resize', schedule);
    });
  }
}
