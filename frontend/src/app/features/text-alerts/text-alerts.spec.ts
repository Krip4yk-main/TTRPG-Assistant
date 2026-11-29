import { Component } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Router, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { provideTranslateService } from '@ngx-translate/core';
import { Subject } from 'rxjs';
import type { MeDto, MyTextAlertDto } from '@nri/shared';
import { AuthStore } from '../../core/auth/auth.store';
import { SocketService } from '../../core/realtime/socket.service';
import { focusFieldFromFragment } from '../../core/text-alerts/focus-field';
import { MyTextAlertsStore } from '../../core/text-alerts/my-text-alerts.store';
import { TextAlertsBus } from '../../core/text-alerts/text-alerts-bus';
import { TextAlertsBanner } from './text-alerts-banner/text-alerts-banner';
import { TextAlertsList } from './text-alerts-list/text-alerts-list';

const me = { id: 7, publicId: 'abcdefghjk', role: 'user', status: 'active' } as MeDto;

const alert = (id: number, over: Partial<MyTextAlertDto> = {}): MyTextAlertDto => ({
  id,
  source: 'game',
  field: 'description',
  cause: 'language',
  game: { id: 5, title: 'Туман' },
  text: 'Текст гри',
  createdAt: '2026-11-24T10:00:00.000Z',
  ...over,
});
const nick = (id: number) =>
  alert(id, { source: 'nickname', field: 'nickname', cause: 'rules', game: null, text: 'Нік' });

describe('попередження про тексти', () => {
  let http: HttpTestingController;
  let connected$: Subject<void>;

  beforeEach(() => {
    localStorage.clear();
    connected$ = new Subject();
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        provideTranslateService(),
        {
          provide: SocketService,
          useValue: {
            connect: vi.fn(),
            disconnect: vi.fn(),
            on: () => new Subject(),
            connected$,
            sessionLost$: new Subject(),
          },
        },
      ],
    });
    TestBed.inject(AuthStore).setMe(me);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    http.verify();
    localStorage.clear();
    document.getElementById('main-content')?.remove();
  });

  const list = (items: MyTextAlertDto[]) => http.expectOne('/api/me/text-alerts').flush({ items });

  async function render<T>(type: new () => T, items: MyTextAlertDto[]) {
    const fixture = TestBed.createComponent(type);
    const settle = async () => {
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
    };
    await settle();
    list(items);
    await settle();
    return { fixture, settle, el: fixture.nativeElement as HTMLElement };
  }

  describe('смуга', () => {
    it('без попереджень порожня й не займає місця', async () => {
      const { el } = await render(TextAlertsBanner, []);
      expect(el.querySelector('.banner[data-alert]')).toBeNull();
      expect(el.classList).toContain('empty');
    });

    it('найновіше попередження з посиланням на поле; кілька — посилання на всі', async () => {
      const { el } = await render(TextAlertsBanner, [alert(2), nick(1)]);
      expect(el.querySelector('.banner')!.textContent).toContain('textAlerts.band.text');
      expect(el.querySelector('a.to-field')!.getAttribute('href')).toBe(
        '/games/5/edit#description',
      );
      const more = el.querySelector('a.more')!;
      expect(more.getAttribute('href')).toBe('/account#text-alerts');
      expect(more.getAttribute('aria-label')).toBe('textAlerts.moreAria');
      // Живий регіон — лише повідомлення: без кнопок і посилань.
      expect(el.querySelector('[role="status"]')!.querySelector('a, button')).toBeNull();
      expect(el.querySelector('.close')!.getAttribute('aria-label')).toBe('textAlerts.close');
      expect(el.querySelector('.false-alarm')!.getAttribute('aria-label')).toBe(
        'textAlerts.falseAlarm: textAlerts.fields.description',
      );
    });

    it('нік — до зміни ніка; відгук — до гри (змінити його не можна)', async () => {
      const { el, settle } = await render(TextAlertsBanner, [nick(1)]);
      expect(el.querySelector('.banner')!.textContent).toContain('textAlerts.band.nickname.rules');
      expect(el.querySelector('a.to-field')!.getAttribute('href')).toBe('/account#nickname');
      expect(el.querySelector('a.more')).toBeNull();

      TestBed.inject(TextAlertsBus).notifySaved();
      list([alert(3, { source: 'rating', field: 'comment' })]);
      await settle();
      expect(el.querySelector('.banner')!.textContent).toContain('textAlerts.band.rating');
      expect(el.querySelector('a.to-field')!.getAttribute('href')).toBe('/games/5');
    });

    it('«Хибна тривога» — запит, попередження зникає, фокус на вміст', async () => {
      document.body.insertAdjacentHTML(
        'beforeend',
        '<main id="main-content" tabindex="-1"></main>',
      );
      const { el, settle } = await render(TextAlertsBanner, [alert(2)]);
      el.querySelector<HTMLButtonElement>('.false-alarm')!.click();
      await settle();
      http.expectOne('/api/me/text-alerts/2/false-alarm').flush(null);
      await settle();
      list([]);
      await settle();
      expect(el.querySelector('.banner[data-alert]')).toBeNull();
      expect(document.activeElement?.id).toBe('main-content');
    });

    it('відмова «Хибної тривоги» показується, попередження лишається', async () => {
      const { el, settle } = await render(TextAlertsBanner, [alert(2)]);
      el.querySelector<HTMLButtonElement>('.false-alarm')!.click();
      await settle();
      http
        .expectOne('/api/me/text-alerts/2/false-alarm')
        .flush({ error: { code: 'RATE_LIMITED' } }, { status: 429, statusText: 'X' });
      await settle();
      await settle();
      expect(el.querySelector('[role="status"] [role="alert"]')).toBeNull();
      expect(el.querySelector('.error')!.textContent).toContain('errors.RATE_LIMITED');
      expect(el.querySelector('.banner[data-alert]')).not.toBeNull();
    });

    it('закрите не повертається для тих самих текстів, а для нового — з’являється', async () => {
      const { el, settle } = await render(TextAlertsBanner, [alert(2), nick(1)]);
      el.querySelector<HTMLButtonElement>('.close')!.click();
      await settle();
      expect(el.querySelector('.banner[data-alert]')).toBeNull();
      expect(localStorage.getItem('nri.textAlerts.closed.7')).toBe('[2,1]');

      connected$.next();
      list([alert(2), nick(1)]);
      await settle();
      expect(el.querySelector('.banner[data-alert]')).toBeNull();

      TestBed.inject(TextAlertsBus).notifySaved();
      list([alert(3), nick(1)]);
      await settle();
      expect(el.querySelector('.banner')!.getAttribute('data-alert')).toBe('3');
    });
  });

  describe('розділ налаштувань', () => {
    it('без попереджень його немає', async () => {
      const { el } = await render(TextAlertsList, []);
      expect(el.querySelector('section')).toBeNull();
    });

    it('показує й закриті в смузі; «Хибна тривога» прибирає рядок і підтверджує', async () => {
      localStorage.setItem('nri.textAlerts.closed.7', '[1,2]');
      const { el, settle } = await render(TextAlertsList, [alert(2), nick(1)]);
      expect(el.querySelectorAll('li')).toHaveLength(2);
      expect(el.querySelector('.quote')!.textContent).toBe('Текст гри');
      el.querySelector<HTMLButtonElement>('[data-alert="2"] .false-alarm')!.click();
      await settle();
      http.expectOne('/api/me/text-alerts/2/false-alarm').flush(null);
      await settle();
      list([nick(1)]);
      await settle();
      expect(el.querySelectorAll('li')).toHaveLength(1);
      expect(el.querySelector('.message')!.textContent).toContain('textAlerts.marked');
    });
  });

  describe('сховище', () => {
    it('тривоги вже немає (404) — прибирає її без помилки', async () => {
      const store = TestBed.inject(MyTextAlertsStore);
      TestBed.tick();
      list([alert(2)]);
      const done = store.markFalse(2);
      http
        .expectOne('/api/me/text-alerts/2/false-alarm')
        .flush({ error: { code: 'NOT_FOUND' } }, { status: 404, statusText: 'X' });
      await done;
      expect(store.items()).toEqual([]);
      list([]);
    });

    it('пізня відповідь старого запиту не перезаписує новішу', async () => {
      const store = TestBed.inject(MyTextAlertsStore);
      TestBed.tick();
      const first = http.expectOne('/api/me/text-alerts');
      const refreshed = store.refresh();
      list([alert(9)]);
      await refreshed;
      first.flush({ items: [] });
      await Promise.resolve();
      expect(store.items().map((a) => a.id)).toEqual([9]);
    });

    it('вихід прибирає попередження', async () => {
      const store = TestBed.inject(MyTextAlertsStore);
      TestBed.tick();
      list([alert(2)]);
      await Promise.resolve();
      TestBed.inject(AuthStore).setMe(null);
      TestBed.tick();
      expect(store.items()).toEqual([]);
    });
  });
});

@Component({ templateUrl: './text-alerts.spec.html' })
class FieldPage {
  constructor() {
    focusFieldFromFragment(() => true, { field: '#target' });
  }
}

describe('focusFieldFromFragment', () => {
  let fixture: ComponentFixture<unknown>;

  it('фокус на полі; фрагмент зникає з адреси, тож посилання спрацює знову', async () => {
    TestBed.configureTestingModule({
      providers: [provideRouter([{ path: 'page', component: FieldPage }])],
    });
    const harness = await RouterTestingHarness.create();
    fixture = harness.fixture;
    const router = TestBed.inject(Router);
    for (let i = 0; i < 2; i++) {
      (document.activeElement as HTMLElement | null)?.blur();
      await harness.navigateByUrl('/page?x=1#field');
      await fixture.whenStable();
      expect(document.activeElement?.id).toBe('target');
      expect(router.url).toBe('/page?x=1');
    }
  });

  it('невідомий фрагмент не чіпає', async () => {
    TestBed.configureTestingModule({
      providers: [provideRouter([{ path: 'page', component: FieldPage }])],
    });
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl('/page#toString');
    await harness.fixture.whenStable();
    expect(document.activeElement?.id).not.toBe('target');
    expect(TestBed.inject(Router).url).toBe('/page#toString');
  });
});
