import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { provideTranslateService, TranslateService } from '@ngx-translate/core';
import uk from '../../../../assets/i18n/uk.json';
import { PublicConfigStore } from '../../../core/config/public-config.store';
import { LegalPage } from './legal-page';

describe('LegalPage', () => {
  async function render(doc: 'privacy' | 'terms') {
    vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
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
    const fixture = TestBed.createComponent(LegalPage);
    fixture.componentRef.setInput('doc', doc);
    fixture.detectChanges();
    await fixture.whenStable();
    return { fixture, el: fixture.nativeElement as HTMLElement };
  }

  const config = (contactEmail: unknown) => ({
    telegramBotUsername: null,
    providers: { telegram: false, google: false, discord: false },
    contactEmail,
  });

  it('політика: редакція, володілець, зміст із якорями', async () => {
    const { el } = await render('privacy');
    expect(el.querySelector('h1')!.textContent).toBe('Політика приватності');
    expect(el.textContent).toContain('Редакція від 29 листопада 2026');
    expect(el.textContent).toContain('ФОП Михальченко Вячеслав / PE Mykhalchenko Viacheslav');
    const toc = [...el.querySelectorAll<HTMLAnchorElement>('.toc a')];
    for (const a of toc) {
      const [path, id] = a.getAttribute('href')!.split('#');
      expect(path).toBe('/privacy');
      expect(el.querySelector(`h2[id="legal-${id}"]`)!.textContent).toContain(a.textContent);
    }
    expect(toc.length).toBeGreaterThan(5);
  });

  it('без email — кнопка відгуку й «Про проєкт»; з email — адреса', async () => {
    const { fixture, el } = await render('terms');
    const contact = () => el.querySelector('nri-legal-contact')!;
    expect(contact().querySelector('a')!.getAttribute('href')).toBe('/about');
    const loaded = TestBed.inject(PublicConfigStore).ensureLoaded();
    TestBed.inject(HttpTestingController)
      .expectOne('/api/public-config')
      .flush(config('legal@example.test'));
    await loaded;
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
