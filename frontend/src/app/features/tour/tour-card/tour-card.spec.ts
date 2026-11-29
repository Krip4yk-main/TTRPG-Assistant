import { signal } from '@angular/core';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { TranslateService } from '@ngx-translate/core';
import uk from '../../../../assets/i18n/uk.json';
import { AuthStore } from '../../../core/auth/auth.store';
import { PublicConfigStore } from '../../../core/config/public-config.store';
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
  const tour = {
    card,
    texts,
    busy,
    next: vi.fn(),
    back: vi.fn(),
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
    setup = tourProviders();
    await TestBed.configureTestingModule({
      imports: [TourCard],
      providers: [
        ...setup.providers,
        { provide: TourService, useValue: tour },
        { provide: PublicConfigStore, useValue: { gamesChannelEnabled: channel } },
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

  it('немодальна, з назвою й описом; справжні назви кнопок; номер кроку', async () => {
    await create(state());
    const dialog = q('[role="dialog"]')!;
    expect(dialog.getAttribute('aria-modal')).toBe('false');
    expect(q('#' + dialog.getAttribute('aria-labelledby')!)!.textContent).toContain('Пошук');
    expect(q('#' + dialog.getAttribute('aria-describedby')!)!.textContent).toContain(
      `«${uk.search.saved.saveButton}»`,
    );
    expect(text()).toContain('Крок 2 з 7');
    expect(text()).not.toContain('{{');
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
    Reflect.deleteProperty(document.documentElement, 'clientWidth');
  });

  it('голос дизайну міняє тексти на місці', async () => {
    await create(state());
    texts.set({ ...common, guide: 'Корчмар' });
    await fixture.whenStable();
    expect(q('.nri-tour-guide')!.textContent).toContain('Корчмар');
  });
});
