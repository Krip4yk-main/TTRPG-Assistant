import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TranslateService } from '@ngx-translate/core';
import type { TourDto, TourRole } from '@nri/shared';
import uk from '../../../assets/i18n/uk.json';
import common from './i18n/tour.uk.json';
import { TourOffer } from './tour-offer/tour-offer';
import { TourSettings } from './tour-settings/tour-settings';
import { tourDtoOf, tourProviders } from '../../../testing/tour-testing';
import { TourService } from './tour.service';

describe('рядок і розділ навчання', () => {
  const dto = signal<TourDto | null>(null);
  const offer = signal<TourRole | null>(null);
  const tour = {
    dto,
    offer,
    texts: signal(common),
    ensureLoaded: vi.fn(() => Promise.resolve()),
    open: vi.fn(() => Promise.resolve(true)),
    showOffer: vi.fn(() => Promise.resolve(true)),
    dismissOffer: vi.fn(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    dto.set(null);
    offer.set(null);
    TestBed.configureTestingModule({
      providers: [...tourProviders().providers, { provide: TourService, useValue: tour }],
    });
    const translate = TestBed.inject(TranslateService);
    translate.setTranslation('uk', uk);
    translate.use('uk');
  });

  describe('TourSettings', () => {
    const create = async () => {
      const fixture = TestBed.createComponent(TourSettings);
      await fixture.whenStable();
      const el = fixture.nativeElement as HTMLElement;
      const labels = () =>
        Array.from(el.querySelectorAll('button')).map((b) => b.textContent!.trim());
      return { fixture, el, labels };
    };

    it('стану немає (старий бекенд) — розділу немає', async () => {
      const { el } = await create();
      expect(tour.ensureLoaded).toHaveBeenCalled();
      expect(el.textContent!.trim()).toBe('');
    });

    it('«Скинути» є в усіх, решта — за правилами сервера', async () => {
      dto.set(tourDtoOf([], { state: null, due: false }));
      const { fixture, labels } = await create();
      expect(labels()).toEqual(['Скинути навчання']);
      dto.set(tourDtoOf([], { hasNew: true, roleTraining: ['gm'] }));
      await fixture.whenStable();
      expect(labels()).toEqual(['Показати нове', 'Навчання для майстра', 'Скинути навчання']);
    });

    it('відхилене чи перенесене — «Продовжити» замість «Показати нове»', async () => {
      dto.set(tourDtoOf([], { hasNew: true, canResume: true }));
      const { fixture, el, labels } = await create();
      expect(labels()).toEqual(['Продовжити навчання', 'Скинути навчання']);
      el.querySelector<HTMLElement>('.resume')!.click();
      await fixture.whenStable();
      expect(tour.open).toHaveBeenCalledWith({ type: 'resume' });
    });

    it('кнопки відкривають навчання; збій — повідомлення', async () => {
      dto.set(tourDtoOf([], { hasNew: true, roleTraining: ['player'] }));
      const { fixture, el } = await create();
      for (const s of ['.show-new', '.role', '.reset']) {
        el.querySelector<HTMLElement>(s)!.click();
        await fixture.whenStable();
      }
      expect(tour.open.mock.calls.map((c) => (c as unknown[])[0])).toEqual([
        { type: 'startNew' },
        { type: 'startRole', role: 'player' },
        { type: 'reset' },
      ]);
      tour.open.mockResolvedValueOnce(false);
      el.querySelector<HTMLElement>('.reset')!.click();
      await fixture.whenStable();
      expect(el.querySelector('[role="alert"]')!.textContent).toContain('Не вдалося');
    });
  });

  it('TourOffer: рядок ролі з «Показати» / «Не треба»', async () => {
    const fixture = TestBed.createComponent(TourOffer);
    const el = fixture.nativeElement as HTMLElement;
    await fixture.whenStable();
    expect(el.classList.contains('empty')).toBe(true);
    expect(el.querySelector('button')).toBeNull();
    offer.set('gm');
    await fixture.whenStable();
    expect(el.querySelector('[role="status"]')!.textContent).toContain('майстра');
    el.querySelector<HTMLElement>('.show')!.click();
    expect(tour.showOffer).toHaveBeenCalled();
    el.querySelector<HTMLElement>('.dismiss')!.click();
    expect(tour.dismissOffer).toHaveBeenCalled();
  });
});
