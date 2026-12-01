import { signal } from '@angular/core';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { TranslateService } from '@ngx-translate/core';
import uk from '../../../../assets/i18n/uk.json';
import { AuthStore } from '../../../core/auth/auth.store';
import { PublicConfigStore } from '../../../core/config/public-config.store';
import { ViewModeStore } from '../../../core/view-mode/view-mode.store';
import common from '../i18n/tour.uk.json';
import { tourMe, tourProviders } from '../../../../testing/tour-testing';
import type { TourTexts } from '../tour-texts';
import { TourService, type TourCardState } from '../tour.service';
import { TourCard } from './tour-card';

const state = (over: Partial<TourCardState> = {}): TourCardState => ({
  key: 'search',
  position: { n: 2, total: 7 },
  first: false,
  last: false,
  resume: false,
  leaveTo: null,
  ...over,
});

describe('TourCard', () => {
  let fixture: ComponentFixture<TourCard>;
  let el: HTMLElement;
  let before: HTMLButtonElement;
  const card = signal<TourCardState | null>(null);
  const texts = signal<TourTexts | null>(common);
  const busy = signal(false);
  const channel = signal(false);
  const telegramLogin = signal(true);
  const tour = {
    card,
    texts,
    busy,
    next: vi.fn(),
    back: vi.fn(),
    stay: vi.fn(),
    postpone: vi.fn(),
    decline: vi.fn(),
    chooseRole: vi.fn(),
  };
  let setup: ReturnType<typeof tourProviders>;

  const create = async (first: TourCardState) => {
    card.set(first);
    fixture = TestBed.createComponent(TourCard);
    el = fixture.nativeElement as HTMLElement;
    document.body.append(el);
    await fixture.whenStable();
  };
  const text = () => el.textContent!.replace(/\s+/g, ' ');
  const q = (s: string) => el.querySelector<HTMLElement>(s);
  const key = (target: EventTarget, k = 'Escape') =>
    target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));

  beforeEach(async () => {
    vi.clearAllMocks();
    texts.set(common);
    channel.set(false);
    telegramLogin.set(true);
    setup = tourProviders();
    await TestBed.configureTestingModule({
      imports: [TourCard],
      providers: [
        ...setup.providers,
        { provide: TourService, useValue: tour },
        { provide: PublicConfigStore, useValue: { gamesChannelEnabled: channel, telegramLogin } },
      ],
    }).compileComponents();
    TestBed.inject(AuthStore).setMe(tourMe);
    const translate = TestBed.inject(TranslateService);
    translate.setTranslation('uk', uk);
    translate.use('uk');
    before = document.createElement('button');
    document.body.append(before);
    before.focus();
  });

  afterEach(() => {
    fixture.destroy();
    before.remove();
    el.remove();
  });

  it('модальна, з назвою й описом; справжні назви кнопок; номер кроку', async () => {
    await create(state());
    const dialog = q('[role="dialog"]')!;
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(q('#' + dialog.getAttribute('aria-labelledby')!)!.textContent).toContain('Пошук');
    expect(q('#' + dialog.getAttribute('aria-describedby')!)!.textContent).toContain(
      `«${uk.search.saved.saveButton}»`,
    );
    expect(text()).toContain('Крок 2 з 7');
    expect(text()).not.toContain('{{');
  });

  it('доки відкрита, сторінка недоступна; накладки — доступні; потім усе як було', async () => {
    const overlay = document.createElement('div');
    overlay.className = 'cdk-overlay-container';
    const own = document.createElement('div');
    own.setAttribute('inert', '');
    const menu = document.createElement('div');
    overlay.append(menu);
    document.body.append(overlay, own);
    setup.dom.menu = menu;
    await create(state());
    expect(before.hasAttribute('inert')).toBe(true);
    expect(menu.hasAttribute('inert')).toBe(true);
    expect(overlay.hasAttribute('inert')).toBe(false);
    expect(el.closest('[inert]')).toBeNull();
    expect(getComputedStyle(q('.shield')!).pointerEvents).toBe('auto');
    fixture.destroy();
    expect(before.hasAttribute('inert')).toBe(false);
    expect(menu.hasAttribute('inert')).toBe(false);
    expect(own.hasAttribute('inert')).toBe(true);
    overlay.remove();
    own.remove();
  });

  it('«Перенести» має пояснення', async () => {
    await create(state());
    q('.postpone')!.dispatchEvent(new MouseEvent('mouseenter'));
    const id = q('.postpone')!.getAttribute('aria-describedby')!;
    expect(document.getElementById(id)!.textContent).toBe(common.ui.postponeHint);
  });

  it('фокус — на заголовок кожного кроку, після закриття — туди, де був', async () => {
    await create(state());
    expect(document.activeElement).toBe(q('#nri-tour-title'));
    before.focus();
    card.set(state({ key: 'gameCard', position: { n: 3, total: 7 } }));
    await fixture.whenStable();
    expect(document.activeElement).toBe(q('#nri-tour-title'));
    fixture.destroy();
    el.remove();
    await new Promise((r) => setTimeout(r));
    expect(document.activeElement).toBe(before);
  });

  it('кнопки: Далі, Назад, Перенести, Відмовитись; останній крок — Готово', async () => {
    await create(state());
    q('.next')!.click();
    q('.back')!.click();
    q('.postpone')!.click();
    q('.decline')!.click();
    for (const f of ['next', 'back', 'postpone', 'decline'] as const) {
      expect(tour[f]).toHaveBeenCalledTimes(1);
    }
    expect(q('.next')!.textContent).toContain('Далі');
    card.set(state({ key: 'profile', last: true }));
    await fixture.whenStable();
    expect(q('.next')!.textContent).toContain('Готово');
    expect(text()).toContain(`«${uk.profile.page.block.block}»`);
  });

  it('вітання: вибір ролі замість «Далі», нік, без номера', async () => {
    await create(state({ key: 'welcome', position: null, first: true }));
    expect(text()).toContain('Вітаємо, Gandalf!');
    expect(q('.next')).toBeNull();
    expect(q('.progress')).toBeNull();
    q('[data-role="both"]')!.click();
    expect(tour.chooseRole).toHaveBeenCalledWith('both');
  });

  it('продовження іншої сторінки — питання з назвою кроку', async () => {
    await create(state({ key: 'calendar', resume: true }));
    expect(text()).toContain('Продовжимо навчання?');
    expect(text()).toContain('«Календар доступності»');
    expect(q('.next')!.textContent).toContain('Продовжити');
    expect(q('.back')).toBeNull();
  });

  it('незбережене — питання з назвою наступного кроку: залишитись чи перейти', async () => {
    await create(state({ key: 'calendar', leaveTo: 'notifications' }));
    expect(text()).toContain('Незбережене зникне');
    expect(text()).toContain('«Сповіщення й Telegram»');
    expect(q('.back')).toBeNull();
    q('.stay')!.click();
    q('.next')!.click();
    expect(tour.stay).toHaveBeenCalledTimes(1);
    expect(tour.next).toHaveBeenCalledTimes(1);
  });

  it('прив’язати Telegram радить, лише коли є куди й ще не прив’язано', async () => {
    const line = 'Прив’яжіть Telegram';
    await create(state({ key: 'notifications' }));
    expect(text()).toContain(line);
    telegramLogin.set(false);
    await fixture.whenStable();
    expect(text()).not.toContain(line);
    telegramLogin.set(true);
    TestBed.inject(AuthStore).setMe({
      ...tourMe,
      identities: [{ provider: 'telegram', displayName: null }],
    });
    await fixture.whenStable();
    expect(text()).not.toContain(line);
  });

  it('перемикач: підписи як на екрані; у виді майстра без рядка «Далі відкриємо…»', async () => {
    setup.dom.short = true;
    await create(state({ key: 'viewSwitch' }));
    await fixture.whenStable();
    expect(text()).toContain(`«${uk.shell.viewMode.gmShort}»`);
    expect(text()).not.toContain(`«${uk.shell.viewMode.gm}»`);
    expect(text()).toContain('Далі відкриємо');
    TestBed.inject(ViewModeStore).setMode('gm');
    await fixture.whenStable();
    expect(text()).not.toContain('Далі відкриємо');
  });

  it('елемент з’явився на сторінці — відкрите навчанням меню закриває; поворот — теж', async () => {
    setup.dom.inTheWay = true;
    busy.set(true); // меню відкриває наступний крок — не чіпаємо
    await create(state({ key: 'applications' }));
    expect(setup.dom.closeMenu).not.toHaveBeenCalled();
    busy.set(false);
    document.dispatchEvent(new Event('scroll'));
    await new Promise((r) => requestAnimationFrame(() => setTimeout(r)));
    expect(setup.dom.closeMenu).toHaveBeenCalled();
    setup.dom.inTheWay = false;
    setup.dom.closeMenu.mockClear();
    setup.dom.reveal.mockClear();
    window.dispatchEvent(new Event('resize')); // ширина та сама
    expect(setup.dom.closeMenu).not.toHaveBeenCalled();
    vi.stubGlobal('innerWidth', window.innerWidth + 300);
    window.dispatchEvent(new Event('resize'));
    expect(setup.dom.closeMenu).toHaveBeenCalledTimes(1);
    expect(setup.dom.reveal).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });

  const wider = () => {
    vi.stubGlobal('innerWidth', window.innerWidth + 50);
    window.dispatchEvent(new Event('resize'));
  };
  const later = () => new Promise((r) => setTimeout(r, 200));

  it('поворот, коли людина пише чи працює в діалозі, меню не чіпає', async () => {
    await create(state({ key: 'myGames' }));
    setup.dom.closeMenu.mockClear();
    setup.dom.reveal.mockClear();
    setup.dom.isTyping = true;
    wider();
    setup.dom.isTyping = false;
    setup.dom.busy = true;
    wider();
    setup.dom.busy = false;
    expect(setup.dom.closeMenu).not.toHaveBeenCalled();
    expect(setup.dom.reveal).not.toHaveBeenCalled();
    window.dispatchEvent(new Event('resize')); // звільнились — наступна зміна розміру наздоганяє
    expect(setup.dom.reveal).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });

  it('фокус після меню навчання — туди, де був: кнопка картки, елемент сторінки', async () => {
    await create(state({ key: 'myGames' }));
    await later();
    const menu = document.createElement('button');
    document.body.append(menu);
    setup.dom.menuFocus = menu;
    for (const prev of [q('.next')!, before]) {
      prev.focus();
      wider();
      menu.focus(); // меню забрало фокус
      await later();
      expect(document.activeElement).toBe(prev);
    }
    const other = document.createElement('button');
    document.body.append(other);
    q('.next')!.focus();
    wider();
    other.focus(); // людина сама пішла деінде
    await later();
    expect(document.activeElement).toBe(other);
    other.remove();
    menu.remove();
    vi.unstubAllGlobals();
  });

  it('картка, що змінилась сама, фокусу зі сторінки не забирає', async () => {
    await create(state({ leaveTo: 'calendar' }));
    await later();
    before.focus();
    card.set(state({ quiet: true }));
    await fixture.whenStable();
    await later();
    expect(document.activeElement).toBe(before);
    expect(text()).toContain('Пошук');
  });

  it('довгий текст — унизу видно, що є ще', async () => {
    await create(state());
    const body = q('.body')!;
    expect(body.classList.contains('more')).toBe(false);
    Object.defineProperty(body, 'scrollHeight', { value: 500, configurable: true });
    document.dispatchEvent(new Event('scroll'));
    await new Promise((r) => requestAnimationFrame(() => setTimeout(r)));
    await fixture.whenStable();
    expect(body.classList.contains('more')).toBe(true);
  });

  it('рядок про канал — лише коли канал налаштовано', async () => {
    await create(state({ key: 'createGame' }));
    expect(text()).not.toContain('каналі');
    channel.set(true);
    await fixture.whenStable();
    expect(text()).toContain(`«${uk.games.form.channel.label}»`);
  });

  it('Esc — «Перенести»: з картки завжди, зі сторінки — не з поля й не з накладки', async () => {
    await create(state());
    key(q('.next')!);
    expect(tour.postpone).toHaveBeenCalledTimes(1);
    key(before, 'Enter');
    before.focus();
    setup.dom.busy = true;
    key(before);
    setup.dom.busy = false;
    setup.dom.isTyping = true;
    key(before);
    setup.dom.isTyping = false;
    expect(tour.postpone).toHaveBeenCalledTimes(1);
    key(before);
    expect(tour.postpone).toHaveBeenCalledTimes(2);
    fixture.destroy();
    key(document.body);
    expect(tour.postpone).toHaveBeenCalledTimes(2);
  });

  it('підсвітка навколо елемента не ловить кліків; немає елемента — без неї', async () => {
    const anchor = document.createElement('a');
    vi.spyOn(anchor, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 120, 200, 40));
    document.body.append(anchor);
    Object.defineProperty(document.documentElement, 'clientWidth', {
      value: 1024,
      configurable: true,
    });
    setup.dom.anchors = [anchor];
    await create(state());
    await fixture.whenStable();
    const ring = q('.nri-tour-ring')!;
    expect([ring.style.left, ring.style.top, ring.style.width]).toEqual(['94px', '114px', '212px']);
    expect(getComputedStyle(q('.nri-tour-layer')!).pointerEvents).toBe('none');
    anchor.remove();
    setup.dom.anchors = [];
    await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 20)));
    await fixture.whenStable();
    expect(q('.nri-tour-ring')).toBeNull();
    expect(q('.nri-tour-card')).not.toBeNull();
    // Сторінка вантажиться: підсвітки немає, а затемнення лишається — екран не блимає.
    expect(q('.nri-tour-dim')!.style.clipPath).toBe('none');
    busy.set(true);
    await fixture.whenStable();
    expect(q('.loading')!.textContent).toContain(common.ui.loading);
    busy.set(false);
    Reflect.deleteProperty(document.documentElement, 'clientWidth');
  });

  it('голос дизайну міняє тексти на місці', async () => {
    await create(state());
    texts.set({ ...common, guide: 'Корчмар' });
    await fixture.whenStable();
    expect(q('.nri-tour-guide')!.textContent).toContain('Корчмар');
  });
});
