import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { provideTranslateService, TranslateService } from '@ngx-translate/core';
import uk from '../../../../assets/i18n/uk.json';
import { PublicConfigStore } from '../../../core/config/public-config.store';
import { LegalPage } from './legal-page';

describe('LegalPage', () => {
  async function render(doc: 'privacy' | 'terms', back = false) {
    vi.spyOn(window, 'scrollTo')
      .mockClear()
      .mockImplementation(() => undefined);
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        provideTranslateService({ fallbackLang: 'uk' }),
      ],
    });
    const translate = TestBed.inject(TranslateService);
    translate.setTranslation('uk', uk);
    translate.use('uk');
    if (back) {
      Object.defineProperty(TestBed.inject(Router), 'lastSuccessfulNavigation', {
        value: signal({ trigger: 'popstate' }),
      });
    }
    const fixture = TestBed.createComponent(LegalPage);
    fixture.componentRef.setInput('doc', doc);
    fixture.detectChanges();
    await fixture.whenStable();
    return { fixture, el: fixture.nativeElement as HTMLElement };
  }

  it('«Назад» не гортає сторінку вгору, звичайний перехід — гортає', async () => {
    const { el } = await render('terms');
    expect(el.querySelector('h1')).not.toBeNull();
    expect(window.scrollTo).toHaveBeenCalledWith(0, 0);
    TestBed.resetTestingModule();
    await render('terms', true);
    expect(window.scrollTo).not.toHaveBeenCalled();
  });

  const config = (contactEmail: unknown) => ({
    telegramBotUsername: null,
    providers: { telegram: false, google: false, discord: false },
    contactEmail,
  });

  it('політика: редакція, володілець, зміст із якорями', async () => {
    const { el } = await render('privacy');
    expect(el.querySelector('h1')!.textContent).toBe('Політика конфіденційності');
    expect(el.textContent).toContain('Редакція від 14 грудня 2026');
    expect(el.textContent).toContain('ФОП Михальченко Вячеслав / PE Mykhalchenko Viacheslav');
    const toc = [...el.querySelectorAll<HTMLAnchorElement>('.toc a')];
    for (const a of toc) {
      const [path, id] = a.getAttribute('href')!.split('#');
      expect(path).toBe('/privacy');
      expect(el.querySelector(`h2[id="legal-${id}"]`)!.textContent).toContain(a.textContent);
    }
    expect(toc.length).toBeGreaterThan(5);
  });

  it('абзац про блок спонсора — лише коли спонсор є', async () => {
    const { fixture, el } = await render('privacy');
    expect(el.textContent).not.toContain('Блок «Спонсор сайту»');
    const loaded = TestBed.inject(PublicConfigStore).ensureLoaded();
    TestBed.inject(HttpTestingController)
      .expectOne('/api/public-config')
      .flush({ ...config(null), sponsorBlock: true });
    await loaded;
    fixture.detectChanges();
    expect(el.textContent).toContain('Блок «Спонсор сайту»');
  });

  it('доки налаштування невідомі — запасного контакту немає', async () => {
    const { el } = await render('terms');
    expect(el.querySelector('nri-legal-contact a')).toBeNull();
  });

  it('без email — кнопка відгуку й «Про проєкт»; з email — адреса', async () => {
    const { fixture, el } = await render('terms');
    const contact = () => el.querySelector('nri-legal-contact')!;
    const load = async (email: string | null) => {
      const loaded = TestBed.inject(PublicConfigStore).ensureLoaded();
      const req = TestBed.inject(HttpTestingController).expectOne('/api/public-config');
      if (email) req.flush(config(email));
      else req.flush(null, { status: 503, statusText: 'X' });
      await loaded;
      fixture.detectChanges();
    };
    await load(null);
    expect(contact().querySelector('a')!.getAttribute('href')).toBe('/about');
    await load('legal@example.test');
    fixture.detectChanges();
    expect(contact().querySelector('a')!.getAttribute('href')).toBe('mailto:legal@example.test');
  });

  it.each([[undefined], [null], ['не адреса'], ['a@b.c?subject=x']])(
    'старий чи зіпсований конфіг (%s) — без email',
    async (contactEmail) => {
      const { fixture, el } = await render('terms');
      const loaded = TestBed.inject(PublicConfigStore).ensureLoaded();
      TestBed.inject(HttpTestingController)
        .expectOne('/api/public-config')
        .flush(config(contactEmail));
      await loaded;
      fixture.detectChanges();
      expect(el.querySelector('a[href^="mailto:"]')).toBeNull();
    },
  );
});
